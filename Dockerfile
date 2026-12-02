# syntax=docker/dockerfile:1.7
# FinFlow as ONE container: the API also serves the built web app from the same origin.
# Made for free single-service hosts (e.g. Render). The local Docker stack still uses
# docker-compose.yml with separate backend/ and frontend/ images.
ARG NODE_IMAGE=node:24-alpine

FROM ${NODE_IMAGE} AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM ${NODE_IMAGE} AS api
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY backend/tsconfig.json backend/tsconfig.build.json ./
COPY backend/src ./src
RUN npm run build

FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=4000 \
    STATIC_DIR=/app/public
RUN apk add --no-cache tini
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=api --chown=node:node /app/dist ./dist
COPY --from=web --chown=node:node /web/dist ./public
COPY --chown=node:node backend/package.json ./
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
# The seed is idempotent; it only bootstraps the admins (and demo data when SEED_DEMO_DATA=true).
CMD ["sh", "-c", "if [ -n \"$SEED_ADMIN_EMAIL$SEED_SUPER_ADMIN_EMAIL\" ]; then node dist/scripts/seed.js; fi && exec node dist/server.js"]
