# Alternative Non-Docker Cloud Deployment Guide (Free-Tier Profile)

This document defines the **non-Docker native Node.js deployment profile** for running ParikshaHub across free managed infrastructure alongside the primary 14-container Docker Compose runtime.

> [!IMPORTANT]
> The 14-container Docker Compose stack remains unchanged and is the **recommended environment for full-scale stress testing (`300k` / `900k` / `12k`) and high-concurrency benchmarks**. The single-process `cloud-runtime` profile targets functional demonstrations and small-cohort verification within free-tier quotas.

---

## 1. Architecture Adaptation for Free-Tier Constraints

Running ParikshaHub's 10 separate Node.js processes (6 HTTP APIs + 3 RabbitMQ consumers + Nginx SPA server) inside a single Render Free Web Service (`512 MB` RAM, shared `~0.1` vCPU, **zero free background workers**) causes immediate out-of-memory kills (`~90–125 MB` RSS per separate Prisma+Node runtime ≈ `900+ MB` combined) and exceeds free-tier connection quotas.

To preserve **strict database-per-service isolation**, **transactional outbox + idempotent consumers**, and **RBAC separation** inside a single `512 MB` container without running Docker:

1. **Modular Service Entrypoints (`src/runtime.ts`)**: Every backend package (`application-service`, `examination-service`, `evaluation-service`, `result-service`, `notification-service`, `simulators`) exposes `create*Runtime()` / `buildSimulatorsApp()` alongside its standalone Docker entrypoint. Zero cross-service Prisma queries or shared schemas are introduced.
2. **Unified Native Cloud Host (`apps/cloud-runtime`)**:
   - Launches **one** Node.js process (`node --max-old-space-size=384 dist/index.js`) binding `0.0.0.0:$PORT` (default `10000`).
   - Shares **one** `RabbitClient` (`amqps://`), **one** `RedisClient` (`rediss://` TLS enabled automatically), and **one** AWS SDK `S3Client` (`S3_FORCE_PATH_STYLE=true`) across all modules, keeping AMQP connections at **1** (well below CloudAMQP Little Lemur's 20-connection limit).
   - Connects strictly **5 isolated Prisma clients** (`app_db`, `exam_db`, `eval_db`, `result_db`, `notify_db`) with `connection_limit=2` (`10` max DB pool connections across the whole application).
   - Starts HTTP route dispatch (`/api/v1/auth`, `/applications`, `/candidates`, `/payments`, `/objections`, `/examination`, `/evaluation`, `/results`, `/notifications`, `/simulators`) plus background queue consumers (`WORKERS`) and idle-backed-off outbox relays (`OUTBOX_POLL_INTERVAL_MS=2000`, `OUTBOX_IDLE_BACKOFF_MAX_MS=10000`) inside the same lifecycle.
   - Serves the built React SPA (`apps/web/dist`) directly from Express for non-API routes (`/`, `/login`, `/register`, `/verify/:qrToken`).

---

## 2. Empirical Memory Footprint & Honest Free-Tier Evaluation

Measured locally against live isolated PostgreSQL databases (`5` DBs), RabbitMQ, Redis, and S3-compatible object storage using `node --max-old-space-size=384 apps/cloud-runtime/dist/index.js` (`ENABLE_TEST_CONTROLS=false`, `SEED_DEMO_ACCOUNTS=false`, `CLOCK_MODE=system`):

| Metric | Observed Measurement | Notes |
| --- | --- | --- |
| Cold boot to `/ready` `200` (`10/10` dependency checks) | **`7,974 ms`** (`~8.0 s`) | Includes loading 5 Prisma engines + AMQP + Redis + S3 buckets |
| Resident Set Size (RSS) at HTTP listen | **`108.6 MB`** (`31.6 MB` V8 heap) | Single unified process with SPA serving enabled |
| RSS after `/ready` probe (`10` checks) | **`118.2 MB`** | Leaves `~393 MB` headroom under Render Free's `512 MB` RAM limit |
| RSS after auth + multi-service summary workload | **`125.7 MB`** | Covers `/`, `/verify/:qrToken`, login, and cross-service reads |
| Test-control gating (`ENABLE_TEST_CONTROLS=false`) | `/auth/demo-accounts` -> `404`; `/internal/clock` & `/internal/faults` -> `403` | Verified even when `X-Test-Control-Token` header is supplied |

### Free-Tier Limits, Caveats & Genuine Blockers

| Provider | Free Plan Limit | Operational Impact & Mitigation |
| --- | --- | --- |
| **Render Free Web Service** | `512 MB` RAM, shared `~0.1` vCPU, sleeps after `15 min` HTTP inactivity, **no free background workers** | In-process RabbitMQ workers run while awake. Cold wake takes `~30–60 s`. Outbox events remain durable in PostgreSQL while asleep and flush on wakeup. |
| **Neon Free PostgreSQL** | `0.5 GB` storage, `100 CU-hours/month`, auto-suspend after `5 min` idle | Idle outbox exponential backoff (`2s -> 10s`) and conservative sweeps (`5s`/`10s`) avoid constant compute wakeup polling. Note: `prisma migrate deploy` must use direct non-pooler `*_DIRECT_DATABASE_URL` endpoints. |
| **CloudAMQP Little Lemur** | `20` max AMQP connections, `1M` messages/month | Single shared `RabbitClient` uses `1` TCP/TLS connection with automatic bounded exponential reconnect on transient resets. |
| **Upstash Redis** | `500k` commands/month, TLS (`rediss://`) required | Shared client detects `rediss://` and enables TLS automatically (`rejectUnauthorized: true`). |
| **Supabase Storage (S3 API)** | S3-compatible endpoint requiring path-style addressing (`S3_FORCE_PATH_STYLE=true`) | Three buckets required (`parikshahub-photos`, `parikshahub-admit-cards`, `parikshahub-sheets`); signed public/internal reads never expose PII on QR verification. |
| **Hard Scale Blocker (Render Free)** | `512 MB` / `0.1` vCPU ceiling + 100s request timeout | Large assessment scale tests (**`300k` allocation, `900k` SMS fan-out, `12k` objections**) **are NOT viable on Render Free** and require `>= 2 GB` RAM + dedicated worker dynos (or local Docker Compose). |

---

## 3. Managed Services Provisioning Checklist

1. **Neon (`5` isolated databases on one project)**:
   - Create databases: `app_db`, `exam_db`, `eval_db`, `result_db`, `notify_db` (preferably with distinct DB roles per database matching `AGENTS.md`).
   - Record both pooled (`-pooler...sslmode=require&pgbouncer=true&connection_limit=2`) and direct (`...sslmode=require`) connection strings for each DB.
2. **CloudAMQP**: Create a Little Lemur instance; copy its `amqps://...` URI to `RABBITMQ_URL`.
3. **Upstash Redis**: Create a Redis database; copy its `rediss://default:PASSWORD@HOST:PORT` URI to `REDIS_URL`.
4. **Supabase Storage**: Create three private buckets (`parikshahub-photos`, `parikshahub-admit-cards`, `parikshahub-sheets`), generate an S3 Access Key & Secret Key in Storage Settings, and set `S3_ENDPOINT=https://<PROJECT_REF>.storage.supabase.co/storage/v1/s3` with `S3_FORCE_PATH_STYLE=true`.
5. **Render Blueprint / Web Service**:
   - Blueprint file: [render.yaml](file:///c:/Users/Mudit/Desktop/PariskhaHub/render.yaml)
   - Build command: `pnpm install --frozen-lockfile && pnpm run build:cloud`
   - Start command: `pnpm run start:cloud`
   - Health check path: `/health` (and deep dependency probe at `/ready`)
   - Reference environment template: [.env.cloud.example](file:///c:/Users/Mudit/Desktop/PariskhaHub/.env.cloud.example) (never commit `.env` with real secrets).

---

## 4. Schema Migration & Starter Seeding Commands

Run schema migrations **outside** the web boot path (from CI or a local workstation with `.env` configured using `*_DIRECT_DATABASE_URL`):

```bash
# 1. Install workspace dependencies and compile services + web + cloud-runtime
pnpm install --frozen-lockfile
pnpm run build:cloud

# 2. Apply Prisma migrations safely across all 5 isolated databases
pnpm run migrate:cloud

# 3. Optional for demo environments ONLY: seed staff/demo accounts and starter centre D01-CLOUD-01 (idempotent)
pnpm run seed:cloud

# 4. Start unified cloud server locally or via Render startCommand
pnpm run start:cloud
```

> [!WARNING]
> Always keep `ENABLE_TEST_CONTROLS=false`, `SEED_DEMO_ACCOUNTS=false`, and `CLOCK_MODE=system` in any internet-facing environment, and generate unique 32+ character random values for `AUTH_JWT_SECRET`, `INTERNAL_SERVICE_TOKEN`, `DEPARTMENT_WEBHOOK_SECRET`, and `TEST_CONTROL_TOKEN`.

---

## 5. Split Vercel Frontend (`apps/web`) + Render Backend (`apps/cloud-runtime`) Configuration

When deploying `apps/web` separately on **Vercel** (`Root Directory: apps/web`) while hosting `apps/cloud-runtime` on **Render**:

1. **Preserve First-Party Session Cookies via Vercel Rewrites (`apps/web/vercel.json`)**:
   - `apps/web/src/lib/api.ts` calls relative paths (`/api/v1/...`), and `application-service` issues `HttpOnly; SameSite=Lax; Secure` JWT cookies (`parikshahub_session`).
   - Using Vercel `rewrites` from `/api/:path*` and `/simulators/:path*` to `https://<YOUR-RENDER-BACKEND>.onrender.com/...` keeps cookies **same-origin** on the Vercel domain (no cross-site `SameSite=None` breakage or CORS cookie blocking), and falls back non-API paths to `/index.html` for React Router (`/login`, `/verify/:qrToken`, `/candidate`, `/controller`, `/scanning-hub`, `/evaluation`, `/ops`).
   - Keep `VITE_API_BASE` unset on Vercel so requests stay same-origin through rewrites.
2. **QR Public URL & Proxy Trust**:
   - Set `PUBLIC_VERIFY_BASE_URL=https://<YOUR-VERCEL-DOMAIN>.vercel.app` on Render so admit-card QR codes link to the Vercel public verification page.
   - Express runs with `app.set('trust proxy', 1)` and checks `X-Forwarded-Proto: https` (forwarded by Vercel + Render) so `Secure` cookies work properly.
3. **Cold-Start Rewrite Timeout Caveat**:
   - Render Free sleeps after 15 minutes of inactivity (`30–60s` cold start), which exceeds Vercel Hobby's serverless/rewrite gateway timeout (`~10–25s`) and can cause an initial `504` on `/api/...`. Hit Render `/health` directly to warm the backend before live demos or schedule an external `/health` ping every 10–14 minutes.
