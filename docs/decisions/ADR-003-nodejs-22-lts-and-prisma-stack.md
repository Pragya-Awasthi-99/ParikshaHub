# ADR-003: Node.js 22 LTS, CommonJS Workspace Build, and Prisma Stack

## Status
Accepted

## Context
The host machine has Node.js `v26.14.0`, while containerized deployments need a stable LTS runtime supported by Prisma, Express 4, `amqplib`, and `ioredis`.

## Decision
1. Pin **`node:22-alpine` (LTS)** across all service Dockerfiles with `openssl` installed for Prisma's query engine.
2. Use **`pnpm` workspaces** (`12.26.0`) with TypeScript compiled to CommonJS (`module: CommonJS`, `moduleResolution: Node`) for backend packages/services and ESNext/Bundler (`Vite`) for the React frontend.
3. Use **Prisma 6** (`^6.3.1`) with committed SQL migrations (`prisma migrate deploy` on container startup) and isolated `node_modules/.prisma/client` per pnpm workspace package.

## Alternatives Considered
1. **Using host Node 26 in Docker**: Risk of native addon / Prisma engine / dependency incompatibilities.
2. **ESM (`NodeNext`) on backend**: Causes CJS/ESM default-export friction with `amqplib` and `pino-http`.

## Trade-offs & Limitations
- For high-volume batch inserts (e.g., 900k seat allocations or 300k re-scores), Prisma ORM row-by-row calls are too slow; those paths will use `createMany` / batched `$executeRaw` SQL.
