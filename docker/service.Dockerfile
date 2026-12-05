FROM node:22-alpine

RUN apk add --no-cache openssl \
  && corepack enable \
  && corepack prepare pnpm@12.26.0 --activate

WORKDIR /app

COPY pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY pnpm-lock.yaml* ./
COPY packages/shared/package.json packages/shared/
COPY packages/scenario-runner/package.json packages/scenario-runner/
COPY services/application-service/package.json services/application-service/
COPY services/examination-service/package.json services/examination-service/
COPY services/evaluation-service/package.json services/evaluation-service/
COPY services/result-service/package.json services/result-service/
COPY services/notification-service/package.json services/notification-service/
COPY services/simulators/package.json services/simulators/
COPY apps/web/package.json apps/web/

RUN if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile; else pnpm install --no-frozen-lockfile; fi

COPY packages/shared packages/shared
RUN pnpm --filter @parikshahub/shared build

ARG SERVICE_DIR
ARG SERVICE_PKG
COPY ${SERVICE_DIR} ${SERVICE_DIR}
RUN pnpm --filter ${SERVICE_PKG} build

WORKDIR /app/${SERVICE_DIR}
CMD ["node", "dist/index.js"]
