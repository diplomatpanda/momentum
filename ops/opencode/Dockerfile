FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee

RUN npm install --global --no-audit --no-fund opencode-ai@1.19.3 \
    && test "$(opencode --version)" = "1.19.3" \
    && npm install --prefix /etc/momentum --save-exact --no-audit --no-fund @opencode-ai/plugin@1.19.3 \
    && mkdir -p /etc/momentum/config/opencode \
    && ln -s /etc/momentum/node_modules /etc/momentum/config/opencode/node_modules \
    && cp /etc/momentum/package.json /etc/momentum/config/opencode/package.json \
    && cp /etc/momentum/package-lock.json /etc/momentum/config/opencode/package-lock.json \
    && touch /etc/momentum/config/opencode/.gitignore

COPY opencode.json opencode-go.json crew-search.mjs crew-search-plugin.mjs /etc/momentum/
WORKDIR /sandbox
ENV HOME=/tmp XDG_CONFIG_HOME=/etc/momentum/config XDG_DATA_HOME=/tmp/data \
    XDG_CACHE_HOME=/tmp/cache XDG_STATE_HOME=/tmp/state \
    OPENCODE_CONFIG=/etc/momentum/opencode.json OPENCODE_DISABLE_MODELS_FETCH=true \
    OPENCODE_DISABLE_DEFAULT_PLUGINS=true OPENCODE_DISABLE_PROJECT_CONFIG=true
USER node
ENTRYPOINT ["opencode", "serve", "--hostname", "0.0.0.0", "--port", "4096"]
