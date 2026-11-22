FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS vendor-download
RUN npm install --no-audit --no-fund --no-save --prefix /opt/codex @openai/codex@0.169.0-alpha.11.1
ADD --checksum=sha256:a25986eaf0c9330aeeec599a139711cb9f267c64562d073a72b751edf5161695 https://downloads.cursor.com/lab/2026.11.19-f005e9d/linux/x64/agent-cli-package.tar.gz /tmp/cursor.tgz
RUN mkdir -p /opt/cursor && tar -xzf /tmp/cursor.tgz --strip-components=1 -C /opt/cursor \
    && ln -s cursor-agent /opt/cursor/agent

FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && test -s /etc/ssl/certs/ca-certificates.crt
COPY --from=vendor-download /opt/codex /opt/codex
COPY --from=vendor-download /opt/cursor /opt/cursor
USER node
RUN test "$(/opt/codex/node_modules/.bin/codex --version)" = 'codex-cli 0.169.0-alpha.11.1' \
    && test "$(/opt/cursor/agent --version)" = '2026.11.19-f005e9d'
