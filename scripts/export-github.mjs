#!/usr/bin/env node
/**
 * 从当前仓库的 opensource 分支导出「无历史」的 GitHub 发布快照：
 * git archive（仅跟踪文件）→ 全新 git init → 单笔根提交 →（可选）推送。
 *
 * 用法：
 *   node scripts/export-github.mjs                     # 仅本地导出到 _export/github
 *   node scripts/export-github.mjs --out D:/path       # 指定输出目录
 *   node scripts/export-github.mjs --remote <url>      # 导出并推送到远程 main
 *   node scripts/export-github.mjs --branch opensource # 源分支（默认 opensource）
 *   node scripts/export-github.mjs --message "..."     # 根提交信息
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const opt = (name, dflt) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const branch = opt("branch", "opensource");
const out = resolve(opt("out", join(REPO, "_export", "github")));
const remote = opt("remote", "");
const message = opt("message", `Ncode 源码快照（${branch}）`);

const git = (cwd, ...a) => execFileSync("git", a, { cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }).trim();

const head = git(REPO, "rev-parse", "--short", branch);
const dirty = git(REPO, "status", "--porcelain", "-uno", "--", ".");
if (dirty) console.warn("[export] 警告：工作区有未提交改动（导出只取已提交内容，不受影响）");

// 1) 快照解压到临时目录
const tmp = mkdtempSync(join(tmpdir(), "ncode-gh-"));
try {
	git(REPO, "archive", "--format=tar", "-o", join(tmp, "snap.tar"), branch);
	const tree = join(tmp, "tree");
	mkdirSync(tree, { recursive: true });
	const sysTar = "C:/Windows/System32/tar.exe";
	execFileSync(existsSync(sysTar) ? sysTar : "tar", ["-xf", join(tmp, "snap.tar"), "-C", tree], { stdio: "inherit" });
	// 2) 目标目录（允许覆盖旧导出）
	if (existsSync(out)) rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	for (const entry of readdirSync(tree)) cpSync(join(tree, entry), join(out, entry), { recursive: true });
} finally {
	rmSync(tmp, { recursive: true, force: true });
}

// 3) 全新仓库 + 单笔根提交
git(out, "init", "-b", "main");
git(out, "add", "-A");
git(out, "commit", "-m", message);
const count = git(out, "rev-list", "--count", "HEAD");
const files = git(out, "ls-files").split("\n").filter(Boolean).length;
console.log(`[export] ${out}`);
console.log(`[export] 源=${branch}@${head} 提交数=${count} 文件数=${files}`);

// 4) 可选推送
if (remote) {
	git(out, "remote", "add", "origin", remote);
	git(out, "push", "-u", "origin", "main");
	console.log(`[export] 已推送到 ${remote} (main)`);
}
