# syntax=docker/dockerfile:1
FROM node:22-alpine AS builder

RUN --mount=type=cache,id=npm-cache,target=/root/.npm npm install -g pnpm@12.26.0

ENV npm_config_network_concurrency=4 \
    npm_config_fetch_retries=5 \
    npm_config_fetch_retry_maxtimeout=60000

WORKDIR /app

COPY pnpm-workspace.yaml pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm fetch --frozen-lockfile

COPY package.json tsconfig.base.json ./
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --filter @parikshahub/web --offline --no-frozen-lockfile

COPY apps/web apps/web
RUN pnpm --filter @parikshahub/web build

FROM nginx:1.27-alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
