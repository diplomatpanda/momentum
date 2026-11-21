FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee

RUN npm install --global --no-audit --no-fund opencode-ai@1.19.3 \
    && test "$(opencode --version)" = "1.19.3"

COPY opencode.json opencode-go.json /etc/momentum/
WORKDIR /sandbox
ENV HOME=/tmp XDG_CONFIG_HOME=/tmp/config XDG_DATA_HOME=/tmp/data \
    XDG_CACHE_HOME=/tmp/cache XDG_STATE_HOME=/tmp/state \
    OPENCODE_CONFIG=/etc/momentum/opencode.json OPENCODE_DISABLE_MODELS_FETCH=true \
    OPENCODE_DISABLE_DEFAULT_PLUGINS=true OPENCODE_DISABLE_PROJECT_CONFIG=true
USER node
ENTRYPOINT ["opencode", "serve", "--pure", "--hostname", "0.0.0.0", "--port", "4096"]
