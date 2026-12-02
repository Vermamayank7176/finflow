# syntax=docker/dockerfile:1.7
# FinFlow API — multi-stage, reproducible (npm ci from the lockfile), non-root runtime.
ARG NODE_IMAGE=node:24-alpine

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: no third-party install scripts run in the build (supply-chain hardening).
# Native modules (bcrypt) ship N-API prebuilds that are resolved at runtime.
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM deps AS build
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=4000
RUN apk add --no-cache tini
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# tini = PID 1: forwards SIGTERM so the app can shut down gracefully, reaps zombies.
ENTRYPOINT ["/sbin/tini", "--"]
# The seed is idempotent; it only bootstraps the admin (and demo data when SEED_DEMO_DATA=true).
CMD ["sh", "-c", "if [ -n \"$SEED_ADMIN_EMAIL$SEED_SUPER_ADMIN_EMAIL\" ]; then node dist/scripts/seed.js; fi && exec node dist/server.js"]
