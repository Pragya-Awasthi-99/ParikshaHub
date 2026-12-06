# syntax=docker/dockerfile:1
FROM node:22-alpine

RUN apk add --no-cache openssl
RUN --mount=type=cache,id=npm-cache,target=/root/.npm npm install -g pnpm@12.26.0

ENV npm_config_network_concurrency=4 \
    npm_config_fetch_retries=5 \
    npm_config_fetch_retry_maxtimeout=60000

WORKDIR /app

# Fetch all tarballs from lockfile first so package.json script edits do not bust downloads,
# and share the pnpm content-addressable store across all services via BuildKit cache mount.
COPY pnpm-workspace.yaml pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm fetch --frozen-lockfile

COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/scenario-runner/package.json packages/scenario-runner/
COPY services/application-service/package.json services/application-service/
COPY services/examination-service/package.json services/examination-service/
COPY services/evaluation-service/package.json services/evaluation-service/
COPY services/result-service/package.json services/result-service/
COPY services/notification-service/package.json services/notification-service/
COPY services/simulators/package.json services/simulators/
COPY apps/web/package.json apps/web/
COPY apps/cloud-runtime/package.json apps/cloud-runtime/

RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --offline --frozen-lockfile

COPY packages/shared packages/shared
RUN pnpm --filter @parikshahub/shared build

ARG SERVICE_DIR
ARG SERVICE_PKG
COPY ${SERVICE_DIR} ${SERVICE_DIR}
RUN pnpm --filter ${SERVICE_PKG} build

WORKDIR /app/${SERVICE_DIR}
CMD ["node", "dist/index.js"]
