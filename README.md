# ParikshaHub

Event-driven government recruitment examination management platform built for the Algohire Technologies Software Engineer (Full Stack) take-home assessment.

> **Status**: Level 2 (Strong Submission) — Scenarios `1, 2, 3, 4, 5, 7, 9, 10, 11, 12, 13, 16`, Invariants `2–4` randomized property tests, `300k`/`900k`/`12k` scale & outage load benchmarks, Server-Verified HS256 JWT Cookie Auth, Strict OMR Grid Rejection (`REQUIRES_REVIEW`), and Role-Isolated `PublicLayout`/`DashboardLayout` Portal UI Implemented. Level 3 scenarios (`6, 8, 14, 15, 17, 18`) remain Planned.

## Live Deployment & Walkthrough Video

- **Public Live URL**: `[TBD — set after public deployment; configure PUBLIC_VERIFY_BASE_URL to match]`
- **Walkthrough Video (≤ 3 min)**: `[TBD — add Google Drive or Loom link with public view access before submission]`

## One-Command Setup (Fresh Clone)

Prerequisite: Docker & Docker Compose (`docker compose` or `docker-compose`).

```bash
cp .env.example .env   # optional for local defaults; required to customize public URLs & secrets
docker compose up -d --build
```

Verify all 14 services and workers are up and passing `/ready`:

```bash
docker compose ps
```

Open the web portal at `http://localhost:8080`:
- `/` — Public overview & quick portal links
- `/login` — Candidate/staff sign-in (`HttpOnly` JWT cookie; displays expandable Demo Passwords card when `ENABLE_TEST_CONTROLS=true`)
- `/register` — Public candidate account registration (establishes `HttpOnly` JWT session and redirects to `/candidate`)
- `/candidate` — Authenticated candidate workspace (`Overview`, 6-step `My Application` wizard with draft persistence, ₹500 fee / waiver receipt, admit card PDF, objections, notifications, and published score breakdown)
- `/verify/:qrToken` — Public admit card QR authenticity check (zero PII exposed)
- `/controller` — Centres & capacities, deterministic allocation, centre cancellation, admit card generation, payment ledger & notification SLA (`CONTROLLER`)
- `/scanning-hub` — Manual + simulated resumable OMR batch ingestion & duplicate audit (`SCANNING_OPERATOR`)
- `/evaluation` — 150-question provisional/revised keys, scoring jobs, corrupt alerts, objection review, Z-score normalisation & scheduled result publication (`EVALUATOR`)
- `/ops` — Service readiness, queue/storage telemetry, and security boundaries (`CONTROLLER`)

## Public / Production Deployment Checklist

Before exposing ParikshaHub at a public URL:

1. **Generate and set unique secrets in `.env`**:
   - Replace `AUTH_JWT_SECRET` (min 16 chars; e.g. `openssl rand -hex 32`).
   - Replace `INTERNAL_SERVICE_TOKEN` (used by `result-service` and `notification-service` when test controls are disabled).
   - Replace `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `RABBITMQ_PASS`, `RABBITMQ_ERLANG_COOKIE`, and `DEPARTMENT_WEBHOOK_SECRET`.
   - Note on PostgreSQL passwords: `infra/postgres/init-dbs.sql` initializes local Compose roles (`app_user`, `exam_user`, `eval_user`, `result_user`, `notify_user`) with `*_pass_dev` on first empty volume creation; for production DB passwords, update `init-dbs.sql` before first boot or point `*_DATABASE_URL` at managed PostgreSQL instances.
2. **Disable test controls & virtual clock**:
   - Set `NODE_ENV=production`, `CLOCK_MODE=system`, and `ENABLE_TEST_CONTROLS=false` (keeps `/internal/clock/*`, `/internal/faults/*`, `/internal/examination/*`, and `/api/v1/auth/demo-accounts` disabled while preserving internal service-to-service result exports & notification contact lookups via `INTERNAL_SERVICE_TOKEN`).
   - Keep `SEED_DEMO_ACCOUNTS=true` if deploying a public evaluation demo requiring the 4 role logins below, or set `SEED_DEMO_ACCOUNTS=false` to disable demo account seeding.
3. **Set public QR verification URL & TLS proxy**:
   - Set `PUBLIC_VERIFY_BASE_URL=https://your-public-domain.example` so admit card PDF QR codes resolve to your live `/verify/:qrToken` page.
   - Terminate HTTPS at a reverse proxy (Caddy/Nginx/Cloudflare/ALB) forwarding `X-Forwarded-Proto: https` and `Host` to `web:8080` (`apps/web/nginx.conf` allows `3m` request bodies matching Express `2mb` JSON uploads and `application-service` sets `Secure` session cookies automatically over HTTPS).
4. **Build and launch**:
   ```bash
   docker compose up -d --build
   ```

## Running Tests, Scenario Runner, and Load Tests

```bash
# Workspace unit & HTTP contract tests + typecheck
pnpm test
pnpm typecheck

# Live container connectivity & virtual-clock sync test (with Docker stack up)
pnpm test:connectivity

# Live scenario integration tests (sequentially for clock/fault/docker-kill isolation)
pnpm test:scenario1
pnpm test:scenario2
pnpm test:scenario3
pnpm test:scenario4
pnpm test:scenario5
pnpm test:scenario7
pnpm test:scenario9
pnpm test:scenario10
pnpm test:scenario11
pnpm test:scenario12
pnpm test:scenario13
pnpm test:scenario16
pnpm exec vitest run tests/integration/portal-e2e.test.ts

# Seeded scenario runner (repeatably driven from --seed)
pnpm scenario -- --scenario smoke --seed 42
pnpm scenario -- --scenario 1 --seed 42
pnpm scenario -- --scenario 4 --seed 42
pnpm scenario -- --scenario 10 --seed 42

# Property-based tests (Invariants 2–4) & scale/outage load benchmarks
pnpm test:property
pnpm test:scale:s2
pnpm test:scale:s4
pnpm test:scale:s9
pnpm test:scale:s11
pnpm test:load:results
# Optional external k6 run:
k6 run tests/load/result-lookups.k6.js
```

## Scaling Workers Independently

```bash
docker compose up -d --scale examination-worker=3 --scale evaluation-worker=2 --scale notification-worker=2
```

## Synthetic Demo Accounts (Local / Demo Deployment)

Seeded idempotently on `application-service` startup when `SEED_DEMO_ACCOUNTS=true` (synthetic test data, zero real credentials):

| Role | Email | Password | Portal Route |
|---|---|---|---|
| `CANDIDATE` | `demo.candidate@parikshahub.test` | `Candidate@2026` | `/candidate` |
| `CONTROLLER` | `controller@parikshahub.test` | `Controller@2026` | `/controller` |
| `SCANNING_OPERATOR` | `scanner@parikshahub.test` | `Scanner@2026` | `/scanning-hub` |
| `EVALUATOR` | `evaluator@parikshahub.test` | `Evaluator@2026` | `/evaluation` |

Note: QR verification URLs default to `PUBLIC_VERIFY_BASE_URL/verify/:qrToken`. Internal clock/fault controls (`/internal/clock/*`, `/internal/faults/*`) require `ENABLE_TEST_CONTROLS=true` and `X-Test-Control-Token`, and are never embedded into the frontend bundle.

## Alternative Non-Docker Cloud Profile (Render + Neon + CloudAMQP + Upstash + Supabase)

For free-tier non-Docker hosting without disrupting the 14-container Docker Compose stack, `apps/cloud-runtime` runs all six Express service modules, in-process RabbitMQ workers, and the built React SPA inside a single `node --max-old-space-size=384` process (`108.6 MB` listen / `118.2 MB` ready / `125.7 MB` post-request measured RSS) while preserving 5 isolated PostgreSQL databases (`connection_limit=2`). See [docs/deployment-cloud.md](docs/deployment-cloud.md), [.env.cloud.example](.env.cloud.example), and [render.yaml](render.yaml).

```bash
pnpm install --frozen-lockfile && pnpm run build:cloud
pnpm run migrate:cloud
pnpm run seed:cloud   # optional: demo portal accounts + starter centre D01-CLOUD-01
pnpm run start:cloud
```

## Documentation Index

- [Solution Document](docs/solution.md) — derived requirements, resolved conflicts, architecture diagram, scenarios status, limitations, and AI usage
- [Architecture Decision Records](docs/decisions/) — key engineering decisions (`ADR-001` through `ADR-012`), alternatives, and trade-offs
- [Interface Specification (OpenAPI)](docs/openapi.yaml) — public and department HTTP APIs
- [Event & Queue Catalogue](docs/events.md) — domain events, schemas, routing, retries, and DLQ behavior
- [Operations Document](docs/operations.md) — deployment, admit-card/result-day scaling, bottlenecks, correctness guarantees, and rough monthly cost
- [Cloud Deployment Guide](docs/deployment-cloud.md) — non-Docker free-tier runtime (`apps/cloud-runtime`), empirical RSS measurements, and managed-provider setup
