#!/usr/bin/env python3
"""组装托管模式镜像构建上下文；默认只构建镜像，验收通过后才导出。

用法：python scripts/build_hosted_image.py [--no-build | --save] [--backend=claude|pi] [--tag=rpc-spawn]
  默认：组装 docker/_context/ → docker build -t ncode-agent-<backend>:<tag>（验收前不导出）
  --save：仅对已存在的镜像执行 docker save | gzip → ncode-agent-<backend>[-<tag>].tar.gz
  --no-build：只组装 docker/_context/，不构建、不导出
  --backend 只影响产物命名与镜像 env NCODE_DEFAULT_WORKER_BACKEND（供人工核对）；侧车/镜像内容两版一致，
  默认后端由 docker/settings.json 的 workers.backend 决定（打 pi 版前先把它改成 "pi"）。

镜像内不包含：API key（env 注入）、ncode.db/ncode-briefs（任务过程状态）、平台下发的任务数据。
"""

import os
import shutil
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STAGE = os.path.join(REPO, "docker", "_context")


def _pi_root():
    # 开发机优先 refs 最新源；开源用户只有合并进仓的 pi/ 快照（以 ncode 源文件存在为准，空目录不算）
    marker = os.path.join("packages", "coding-agent", "src", "extensions", "ncode")
    for p in (os.path.join(REPO, "refs", "pi-mono"), os.path.join(REPO, "pi")):
        if os.path.isdir(os.path.join(p, marker)):
            return p
    return os.path.join(REPO, "pi")


PI_ROOT = _pi_root()
PI_SRC = os.path.join(PI_ROOT, "packages", "coding-agent", "binaries", "linux-x64", "pi")
BIN = os.path.join(REPO, "bin")

KNOWLEDGE = os.path.join(REPO, "knowledge")
TOOLS = os.path.join(REPO, "tools")


def save_image(image, backend, image_tag):
    """验收通过后的独立导出步骤；不构建、不改构建上下文。"""
    if subprocess.run(["docker", "image", "inspect", image], capture_output=True).returncode != 0:
        sys.exit("镜像不存在：%s；先构建并验收，再执行 --save" % image)
    out_name = "ncode-agent-%s.tar.gz" % backend if image_tag == "latest" else "ncode-agent-%s-%s.tar.gz" % (backend, image_tag)
    out = os.path.join(REPO, out_name)
    save = subprocess.Popen(["docker", "save", image], stdout=subprocess.PIPE)
    with open(out, "wb") as f:
        gz = subprocess.Popen(["gzip", "-c"], stdin=save.stdout, stdout=f)
        gz.wait()
    save.wait()
    if save.returncode != 0:
        sys.exit("docker save failed")
    print("OK", out, os.path.getsize(out), "bytes")


def main():
    build = "--no-build" not in sys.argv
    # --backend 只管命名与 env 标注；镜像内容两版一致（侧车都在），默认后端看 docker/settings.json
    backend = "claude"
    image_tag = "latest"
    args = sys.argv[1:]
    save = "--save" in args
    for i, arg in enumerate(args, 1):
        if arg.startswith("--backend="):
            backend = arg.split("=", 1)[1].strip() or backend
        elif arg.startswith("--tag="):
            image_tag = arg.split("=", 1)[1].strip() or image_tag
        elif arg == "--tag" and i + 1 < len(args):
            image_tag = args[i + 1].strip() or image_tag
    if backend not in ("claude", "pi"):
        sys.exit("--backend 仅支持 claude | pi")
    image = "ncode-agent-%s:%s" % (backend, image_tag)
    if save:
        save_image(image, backend, image_tag)
        return
    missing = [p for p in (KNOWLEDGE, TOOLS) if not os.path.isdir(p)]
    if missing:
        sys.exit(
            "缺少发行资产: %s；见 README「发行资产与目录结构」，把资产解压到 knowledge/、tools/"
            % ", ".join(missing)
        )
    if os.path.exists(STAGE):
        shutil.rmtree(STAGE)
    os.makedirs(os.path.join(STAGE, "agent"))

    shutil.copy2(PI_SRC, os.path.join(STAGE, "pi"))
    # pi 旁挂资源：photon wasm（read 图片内联必需，缺了 agent 永远看不到截图/验证码）
    # + ncode-tunnel（pivot gen_neoreg 需要，缺了隧道全灭只能手搓 relay）
    shutil.copy2(os.path.join(BIN, "photon_rs_bg.wasm"), os.path.join(STAGE, "photon_rs_bg.wasm"))
    shutil.copytree(os.path.join(BIN, "ncode-tunnel"), os.path.join(STAGE, "ncode-tunnel"))
    for f in ["Dockerfile", "entrypoint.sh", "logfilter.py"]:
        shutil.copy2(os.path.join(REPO, "docker", f), os.path.join(STAGE, f))
    # 基准镜像（完整 kali，变更率最低）与 base 镜像（瘦身层）不存在时先建；
    # 应用镜像 FROM ncode-base:latest，apt 不再随应用改动重装
    full_exists = subprocess.run(["docker", "image", "inspect", "ncode-kali-full:latest"],
                                 capture_output=True).returncode == 0
    if not full_exists:
        # php-static 与 jdk8.tar.gz 只需进构建 context（两个 Dockerfile COPY 它们）；
        # 应用镜像不 COPY，避免 context 双份 120MB
        shutil.copytree(os.path.join(REPO, "docker", "php-static"), os.path.join(STAGE, "php-static"))
        shutil.copy2(os.path.join(REPO, "docker", "jdk8.tar.gz"), os.path.join(STAGE, "jdk8.tar.gz"))
        print("base image missing, building ncode-kali-full:latest (完整 kali 基准，首次 ~30min)…", flush=True)
        subprocess.run(["docker", "build", "-t", "ncode-kali-full:latest",
                        "-f", os.path.join(REPO, "docker", "Dockerfile.kali-full"), STAGE], check=True)
    base_exists = subprocess.run(["docker", "image", "inspect", "ncode-base:latest"],
                                 capture_output=True).returncode == 0
    if not base_exists:
        if not os.path.isdir(os.path.join(STAGE, "php-static")):
            shutil.copytree(os.path.join(REPO, "docker", "php-static"), os.path.join(STAGE, "php-static"))
            shutil.copy2(os.path.join(REPO, "docker", "jdk8.tar.gz"), os.path.join(STAGE, "jdk8.tar.gz"))
        print("base image missing, building ncode-base:latest (瘦身层)…", flush=True)
        subprocess.run(["docker", "build", "-t", "ncode-base:latest",
                        "-f", os.path.join(REPO, "docker", "Dockerfile.base"), STAGE], check=True)
        shutil.rmtree(os.path.join(STAGE, "php-static"))
        os.remove(os.path.join(STAGE, "jdk8.tar.gz"))
    shutil.copytree(os.path.join(REPO, "prompts"), os.path.join(STAGE, "prompts"))
    # 预编译旧版 PostgreSQL（zonky maven 产物，仿 jdk8 入仓）；应用镜像解包到 /opt/pg96、/opt/pg12
    shutil.copytree(os.path.join(REPO, "docker", "postgres"), os.path.join(STAGE, "postgres"))
    shutil.copy2(os.path.join(REPO, "docker", "platform_prompt.md"), os.path.join(STAGE, "platform_prompt.md"))
    shutil.copy2(os.path.join(REPO, "docker", "models.json.tmpl"), os.path.join(STAGE, "agent", "models.json.tmpl"))
    shutil.copy2(os.path.join(BIN, "AGENTS.md"), os.path.join(STAGE, "AGENTS.md"))
    shutil.copy2(os.path.join(BIN, "AGENTS-worker.md"), os.path.join(STAGE, "AGENTS-worker.md"))
    shutil.copy2(os.path.join(BIN, "scope.json"), os.path.join(STAGE, "scope.json"))
    # settings.json 不含密钥，直接进镜像；models.json 由 entrypoint 从模板+env 生成；本地凭据文件不进镜像
    shutil.copy2(os.path.join(REPO, "docker", "settings.json"), os.path.join(STAGE, "agent", "settings.json"))
    shutil.copytree(KNOWLEDGE, os.path.join(STAGE, "knowledge"))
    shutil.copytree(os.path.join(BIN, "claude-skills"), os.path.join(STAGE, ".claude", "skills"))
    shutil.copytree(TOOLS, os.path.join(STAGE, "tools"))

    # 物化 pi-goal 到 agent/extensions（fork 加载器只认 extensions/ 目录）
    sys.path.insert(0, os.path.join(REPO, "scripts"))
    from package_clean import ensure_claude, vendor_pi_goal
    vendor_pi_goal(STAGE, os.path.join(PKG_SRC := os.path.join(PI_ROOT, "packages", "coding-agent", "binaries", "windows-x64"), "pi.exe"))
    # Claude worker 旁挂：pi 同目录 claude/claude（pi 内无法从 bunfs resolve SDK 平台包）；两版镜像都带，切后端只改 settings.json
    claude_dir = os.path.join(STAGE, "claude")
    os.makedirs(claude_dir)
    shutil.copy2(ensure_claude("linux"), os.path.join(claude_dir, "claude"))
    os.chmod(os.path.join(claude_dir, "claude"), 0o755)

    if not build:
        print("context ready:", STAGE)
        return
    subprocess.run(["docker", "build", "-t", image, STAGE], check=True)
    # 压成单层镜像：purge 掉的包在分层镜像里仍占底层空间（白洞），squash 后体积大幅下降
    subprocess.run(["docker", "rm", "-f", "ncode-squash"], capture_output=True)
    subprocess.run(["docker", "create", "--name", "ncode-squash", "--entrypoint", "/bin/true",
                    image], check=True, capture_output=True)
    exp = subprocess.Popen(["docker", "export", "ncode-squash"], stdout=subprocess.PIPE)
    subprocess.run(["docker", "import",
                    "-c", "ENV TZ=Asia/Shanghai",
                    "-c", "ENV PI_CODING_AGENT_DIR=/app/agent",
                    "-c", "ENV PI_CODING_AGENT_SESSION_DIR=/app/sessions",
                    "-c", "ENV PI_OFFLINE=1",
                    "-c", "ENV NCODE_DEFAULT_WORKER_BACKEND=%s" % backend,
                    "-c", "WORKDIR /app",
                    "-c", 'ENTRYPOINT ["/app/entrypoint.sh"]',
                    "-", image], stdin=exp.stdout, check=True)
    exp.wait()
    subprocess.run(["docker", "rm", "-f", "ncode-squash"], capture_output=True)
    print("image ready:", image)
    print("验收通过后运行: python3 scripts/build_hosted_image.py --tag=%s --save" % image_tag)


if __name__ == "__main__":
    main()
