FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM dependencies AS build
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
RUN mkdir -p public && npm run build && npm run worker:build

FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS owner-export
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 libjxl-tools \
  && rm -rf /var/lib/apt/lists/*
COPY --from=dependencies --chown=node:node /app/node_modules/postgres ./node_modules/postgres
COPY --from=dependencies --chown=node:node /app/package.json ./package.json
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node lib/recurrence-generated-request.mjs ./lib/recurrence-generated-request.mjs
COPY --chown=node:node lib/m25-follow-up-transition.mjs ./lib/m25-follow-up-transition.mjs
COPY --from=build --chown=node:node /app/worker-dist/lib/db/m26-import.js ./worker-dist/lib/db/m26-import.js
COPY --from=build --chown=node:node /app/worker-dist/lib/m26-synthetic-import.js ./worker-dist/lib/m26-synthetic-import.js
COPY --chown=node:node migrations ./migrations
USER node
ENTRYPOINT ["node", "scripts/m20-export.mjs"]

# The restore entrypoint provisions its own database on the fixture service.
FROM owner-export AS restore-fixture
ENV MOMENTUM_M20_FIXTURE_SERVICE=1
ENTRYPOINT ["node", "scripts/m20-restore.mjs", "--restore-disposable"]

# The publisher is the only image that needs write access to the managed asset
# volume and libjxl tooling. The web runtime can mount that volume read-only.
FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS image-publisher
WORKDIR /app
ENV NODE_ENV=production
RUN apt-get update \
  && apt-get install -y --no-install-recommends libjxl-tools \
  && rm -rf /var/lib/apt/lists/*
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=dependencies --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/worker-dist ./worker-dist
COPY --chown=node:node scripts/image-publisher.mjs ./scripts/image-publisher.mjs
COPY --chown=node:node scripts/asset-writer-spool.mjs ./scripts/asset-writer-spool.mjs
RUN mkdir -p /assets /upload-spool/incoming && chown -R node:node /assets /upload-spool
USER node
ENTRYPOINT ["node", "scripts/image-publisher.mjs"]

FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
RUN apt-get update \
  && apt-get install -y --no-install-recommends libjxl-tools \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/migrations ./migrations
COPY --from=build --chown=node:node /app/scripts ./scripts
COPY --from=build --chown=node:node /app/lib/recurrence-generated-request.mjs ./lib/recurrence-generated-request.mjs
COPY --from=build --chown=node:node /app/lib/m25-follow-up-transition.mjs ./lib/m25-follow-up-transition.mjs
COPY --from=build --chown=node:node /app/worker-dist ./worker-dist
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]
