FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee
WORKDIR /app
COPY --chown=node:node scripts/workstation-relay.mjs scripts/workstation-local.mjs ./scripts/
USER node
ENTRYPOINT ["node", "scripts/workstation-relay.mjs"]
