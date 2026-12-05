FROM node:22-alpine AS builder

RUN corepack enable && corepack prepare pnpm@12.26.0 --activate
WORKDIR /app

COPY pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY pnpm-lock.yaml* ./
COPY apps/web/package.json apps/web/

RUN pnpm install --filter @parikshahub/web --no-frozen-lockfile

COPY apps/web apps/web
RUN pnpm --filter @parikshahub/web build

FROM nginx:1.27-alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
