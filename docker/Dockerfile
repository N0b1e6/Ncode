# 应用镜像：FROM ncode-base:latest（kali 全家桶/pip/JDK8/删自带字典见 docker/Dockerfile.base），
# 这里只做应用层 COPY——apt 不重装，构建秒级。
# base 不存在时由 build_hosted_image.py 先行构建。
FROM ncode-base:latest

ENV PI_CODING_AGENT_DIR=/app/agent \
    PI_CODING_AGENT_SESSION_DIR=/app/sessions \
    PI_OFFLINE=1

COPY pi /app/pi
COPY claude /app/claude
COPY photon_rs_bg.wasm /app/
COPY ncode-tunnel /app/ncode-tunnel/
COPY entrypoint.sh /app/entrypoint.sh
COPY logfilter.py /app/logfilter.py
COPY prompts /app/prompts
COPY platform_prompt.md /app/platform_prompt.md
COPY agent/ /app/agent/
COPY AGENTS.md AGENTS-worker.md scope.json /app/
COPY knowledge /app/knowledge
COPY .claude /app/.claude
COPY tools /app/tools
COPY postgres/ /tmp/pg-jars/
RUN echo "3d4bdb64d4bb0a8757f1efacfed3994aa4a0a37002d5222d7be6c3ddea95e474  /tmp/pg-jars/pg96.jar" | sha256sum -c - \
    && echo "f50ddff3308a65e2423ecfd94aefc200d7fe7e2a24d45c6aadb0a6cfbe9284c4  /tmp/pg-jars/pg12.jar" | sha256sum -c - \
    && unzip -q /tmp/pg-jars/pg96.jar -d /tmp/pg96x && python3 -c "import tarfile,glob;tarfile.open(glob.glob('/tmp/pg96x/*.txz')[0]).extractall('/opt/pg96')" \
    && unzip -q /tmp/pg-jars/pg12.jar -d /tmp/pg12x && python3 -c "import tarfile,glob;tarfile.open(glob.glob('/tmp/pg12x/*.txz')[0]).extractall('/opt/pg12')" \
    && chmod +x /opt/pg96/bin/* /opt/pg12/bin/* \
    && rm -rf /tmp/pg-jars /tmp/pg96x /tmp/pg12x \
    && printf '#!/bin/sh\n# 用法: pg-local 96|12 [端口] —— 以 postgres 用户在 127.0.0.1 起本地实例（trust 认证）\ncase "$1" in\n  96) BIN=/opt/pg96/bin; PORT=${2:-5496} ;;\n  12) BIN=/opt/pg12/bin; PORT=${2:-5412} ;;\n  *) echo "usage: pg-local 96|12 [port]"; exit 1 ;;\nesac\nDATA=/tmp/pg-$1data\nmkdir -p "$DATA" && chown postgres:postgres "$DATA"\n[ -f "$DATA/PG_VERSION" ] || runuser -u postgres -- "$BIN/initdb" -D "$DATA" -A trust -U postgres -E UTF8 --locale=C >/dev/null || exit 1\nrunuser -u postgres -- "$BIN/pg_ctl" -D "$DATA" -o "-p $PORT -k /tmp" -l "$DATA/server.log" start\necho "PostgreSQL $1 @ 127.0.0.1:$PORT user=postgres trust; log: $DATA/server.log"\n' > /usr/local/bin/pg-local \
    && chmod +x /usr/local/bin/pg-local
RUN sed -i 's/\r$//' /app/entrypoint.sh /app/logfilter.py \
    && chmod +x /app/pi /app/claude/claude /app/entrypoint.sh \
    && ln -sf /app/claude/claude /usr/local/bin/claude \
    && mkdir -p /app/sessions /app/ncode-briefs \
    && ln -sf /opt/jdk8/bin/java /usr/local/bin/java8 \
    && ln -sf /opt/jdk8/bin/javac /usr/local/bin/javac8 \
    && ln -sf /usr/lib/jvm/java-11-openjdk-amd64/bin/java /usr/local/bin/java11 \
    && ln -sf /usr/lib/jvm/java-11-openjdk-amd64/bin/javac /usr/local/bin/javac11 \
    && printf '#!/bin/sh\nexec /opt/jdk8/bin/java -jar /app/tools/java/ysoserial.jar "$@"\n' > /usr/local/bin/ysoserial \
    && printf '#!/bin/sh\ncd /app/tools/java && exec /opt/jdk8/bin/java -jar /app/tools/java/JNDIExploit.jar "$@"\n' > /usr/local/bin/jndiexploit \
    && printf '#!/bin/sh\nexec sh /app/tools/android/jadx/bin/jadx "$@"\n' > /usr/local/bin/jadx \
    && printf '#!/bin/sh\nexec sh /app/tools/android/dex2jar/d2j-dex2jar.sh "$@"\n' > /usr/local/bin/dex2jar \
    && printf '#!/bin/sh\nexec java11 -jar /app/tools/android/apktool/apktool_3.0.3.jar "$@"\n' > /usr/local/bin/apktool \
    && printf '#!/bin/sh\nexec mono /app/tools/dotnet/dnspy/dnSpy.Console.exe "$@"\n' > /usr/local/bin/dnspy \
    && printf '#!/bin/sh\nexec mono /app/tools/dotnet/de4dot/de4dot.exe "$@"\n' > /usr/local/bin/de4dot \
    && printf '#!/bin/sh\nexec mono /app/tools/dotnet/ysoserial.net/ysoserial.exe "$@"\n' > /usr/local/bin/ysoserial-net \
    && printf '#!/bin/sh\ncd /app/tools/php/phpggc && exec php -d phar.readonly=0 ./phpggc "$@"\n' > /usr/local/bin/phpggc \
    && printf '#!/bin/sh\nexec env PYTHONPATH=/app/tools/php/php-closure/src python3 -m closure.cli "$@"\n' > /usr/local/bin/php-closure \
    && chmod +x /usr/local/bin/ysoserial /usr/local/bin/jndiexploit /usr/local/bin/jadx /usr/local/bin/apktool /usr/local/bin/dnspy /usr/local/bin/de4dot /usr/local/bin/ysoserial-net /usr/local/bin/phpggc /usr/local/bin/php-closure
ENTRYPOINT ["/app/entrypoint.sh"]
