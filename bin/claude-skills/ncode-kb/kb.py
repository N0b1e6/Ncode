#!/usr/bin/env python3
"""知识库检索（移植自 ncode extension/tools/kb.ts，单一真源在 ts）。

用法：
  python3 kb.py "关键词 空格 分词" [limit]
  python3 kb.py "thinkphp rce" 20

扫描环境变量 NCODE_KB_DIRS（冒号分隔目录，缺省 /app/knowledge 全部子目录），
rg 优先（rg -l -i -F），无 rg 回退 grep -ril；按命中词数打分排序。
输出：每行 "<path> — <标题片段>"，最后一行统计。未命中提示 ghsearch。
"""
import os
import re
import shutil
import subprocess
import sys

TOKEN_SPLIT = re.compile(r"[\s,，、;；|]+")


def tokens_of(keyword):
    out = []
    for t in TOKEN_SPLIT.split(keyword.lower()):
        if t and (len(t) >= 2 or re.search(r"[㐀-鿿]", t)):
            out.append(t)
    seen, uniq = set(), []
    for t in out:
        if t not in seen:
            seen.add(t)
            uniq.append(t)
    return uniq[:12]


def scan_dirs():
    env = os.environ.get("NCODE_KB_DIRS", "").strip()
    if env:
        return [d for d in env.split(":") if os.path.isdir(d)]
    root = "/app/knowledge"
    if not os.path.isdir(root):
        root = os.path.join(os.getcwd(), "knowledge")
    if not os.path.isdir(root):
        return []
    return [os.path.join(root, name) for name in sorted(os.listdir(root)) if os.path.isdir(os.path.join(root, name))]


def rg_files(dirs, tokens):
    bin = shutil.which("rg")
    if bin:
        args = [bin, "-l", "-i", "-F", "--no-messages", "--no-ignore"]
        for t in tokens:
            args += ["-e", t]
        args += ["--"] + dirs
    else:
        args = ["grep", "-ril", "-F"]
        for t in tokens:
            args += ["-e", t]
        args += ["--"] + dirs
    try:
        r = subprocess.run(args, capture_output=True, text=True, timeout=30, errors="replace")
    except Exception:
        return []
    return [l.strip() for l in (r.stdout or "").splitlines() if l.strip()]


def score_file(path, tokens):
    try:
        with open(path, "rb") as f:
            raw = f.read(2 * 1024 * 1024)
        text = raw.decode("utf-8", "replace")
    except OSError:
        return 0, ""
    name = os.path.basename(path).lower()
    lower = text.lower()
    distinct = total = 0
    first = -1
    for t in tokens:
        n = lower.count(t)
        if n > 0:
            distinct += 1
            total += n
            if first < 0:
                first = lower.find(t)
    name_hit = any(t in name for t in tokens)
    if first < 0 and not name_hit:
        return 0, ""
    title = re.sub(r"\s+", " ", text[max(0, first - 100) : first + 220]).strip() if first >= 0 else name
    return distinct * 100 + min(total, 60) + (5 if name_hit else 0), title


def main():
    if len(sys.argv) < 2:
        print("用法: kb.py <关键词> [limit]", file=sys.stderr)
        sys.exit(2)
    tokens = tokens_of(sys.argv[1])
    limit = int(sys.argv[2]) if len(sys.argv) > 2 else 20
    dirs = scan_dirs()
    if not dirs or not tokens:
        print("命中 0 条（目录 %s，关键词 %s）" % (len(dirs), len(tokens)))
        print("本地未命中，可用 ncode-ghsearch 检索 GitHub。")
        return
    paths = rg_files(dirs, tokens)
    hits = []
    for p in paths:
        s, title = score_file(p, tokens)
        if s > 0:
            hits.append((s, p, title))
    hits.sort(reverse=True)
    total_files = len(paths)
    print("命中 %d 条（初筛 %d 文件，目录 %d 个）" % (len(hits), total_files, len(dirs)))
    for _s, p, title in hits[:limit]:
        print("%s — %s" % (p, (title or "")[:160]))
    if not hits:
        print("本地未命中，可用 ncode-ghsearch 检索 GitHub。")


if __name__ == "__main__":
    main()
