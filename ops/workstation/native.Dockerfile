ARG BASE_IMAGE
FROM ${BASE_IMAGE}

WORKDIR /app
COPY --chown=node:node scripts/workstation-executor.mjs scripts/workstation-local.mjs ./scripts/
COPY --chown=node:node ops/workstation/native-process.mjs ops/workstation/native-events.mjs ./ops/workstation/

# The provider image supplies its signed CLI and dedicated profile mount.
# Momentum adds only the bounded executor protocol.
USER node
ENTRYPOINT ["node", "/app/scripts/workstation-executor.mjs"]
