# smithers.sh minimal sandbox container:
# Debian trixie + bash + git + curl + Node + pnpm + zmux (zmuxd/zmux) + smithers-hub-hook + smithers-mcp.
# Committing inside the sandbox triggers the post-commit hook so commits land on the hub immediately.
FROM debian:trixie-slim@sha256:a29215f6a35e51e22adffa17f89e9d2ef06214e64a2bad10d765c46aea49f11f
ARG TARGETARCH
ARG NODE_VERSION=26.5.0
ARG NODE_SHA256_AMD64=22b5f47ad6ae78837e4c2b846019965ce1a06ba143de176102294a1bf44fc677
ARG NODE_SHA256_ARM64=308e5fe89a82461ba5a6cf15ff5221b2cdbd7ae87600aa72bb3c3fbdc66412d1
ARG PNPM_VERSION=11.25.0
ARG ZMUX_VERSION=v0.5.0

RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates curl git less libatomic1 openssh-client tini \
  && rm -rf /var/lib/apt/lists/* \
  && case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
       amd64) arch=x64; sum=$NODE_SHA256_AMD64; zmux_arch=linux-x64 ;; \
       arm64) arch=arm64; sum=$NODE_SHA256_ARM64; zmux_arch=linux-arm64 ;; \
       *) echo "unsupported arch" >&2; exit 1 ;; \
     esac \
  && curl -fsSLo /tmp/node.tar.gz "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$arch.tar.gz" \
  && echo "$sum  /tmp/node.tar.gz" | sha256sum -c - \
  && tar -xzf /tmp/node.tar.gz -C /usr/local --strip-components=1 --no-same-owner \
  && rm /tmp/node.tar.gz \
  && npm install -g "pnpm@$PNPM_VERSION" \
  && npm cache clean --force \
  && (curl -fsSL "https://github.com/smithersai/zmux/releases/download/$ZMUX_VERSION/zmux-$zmux_arch.tar.gz" \
      | tar -xz -C /usr/local/bin zmux zmuxd zmux-connect || true) \
  && useradd --create-home --shell /bin/bash --uid 1000 smithers \
  && install -d -o smithers -g smithers -m 0775 /workspace /usr/local/share/smithers-hooks

COPY smithers-hub-hook /usr/local/share/smithers-hooks/post-commit
COPY smithers-mcp.mjs /usr/local/bin/smithers-mcp
RUN chmod +x /usr/local/share/smithers-hooks/post-commit /usr/local/bin/smithers-mcp \
  && git config --system safe.directory '*' \
  && git config --system core.hooksPath /usr/local/share/smithers-hooks

ENV LANG=C.UTF-8 TERM=xterm-256color
USER smithers
WORKDIR /workspace
ENTRYPOINT ["/usr/bin/tini", "--", "/bin/sh", "-c", "zmuxd --foreground 2>/dev/null || exec sleep infinity"]
