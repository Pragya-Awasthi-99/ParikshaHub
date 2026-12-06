# ParikshaHub

Event-driven government recruitment examination management platform built for the Algohire Technologies Software Engineer (Full Stack) take-home assessment.

> **Status**: Priority-1 Scenarios (`1`, `2`, `4`, `7`, `10`), Server-Verified JWT Cookie Auth, Strict OMR Grid Rejection (`REQUIRES_REVIEW`), and Routed Institutional Web Portal UI Implemented & Verified.

## One-Command Setup (Fresh Clone)

Prerequisite: Docker & Docker Compose.

```bash
cp .env.example .env
docker-compose up -d --build
```

Verify all services are healthy:

```bash
docker-compose ps
```

Open the web portal at `http://localhost:8080`:
- `/` — Public overview & quick portal links
- `/login` — Candidate registration and candidate/staff sign-in (`HttpOnly` JWT cookie)
- `/candidate` — 8-step application wizard, ₹500 fee / waiver flow, admit card PDF, and published score diff breakdown
- `/verify/:qrToken` — Public admit card QR authenticity check (zero PII exposed)
- `/controller` — Centres & capacities, deterministic allocation, and admit card generation controls (`CONTROLLER`)
- `/scanning-hub` — Manual + simulated resumable OMR batch ingestion & duplicate audit (`SCANNING_OPERATOR` / `CONTROLLER`)
- `/evaluation` — 150-question provisional/revised answer keys, scoring jobs, Z-score normalisation & result publication (`EVALUATOR` / `CONTROLLER`)
- `/ops` — Service readiness, queue/storage telemetry, and security boundaries (`CONTROLLER` / `EVALUATOR` / `SCANNING_OPERATOR`)

## Running Tests, Scenario Runner, and Load Tests

```bash
# Unit and service tests across all workspaces
pnpm test

# Live container connectivity & virtual-clock sync test (with Docker stack up)
pnpm test:connectivity

# Live scenario integration tests + full web portal HTTP/cookie E2E journey
pnpm test:scenario1
pnpm test:scenario2
pnpm test:scenario4
pnpm test:scenario7
pnpm test:scenario10
pnpm exec vitest run tests/integration/portal-e2e.test.ts

# Seeded scenario runner
pnpm scenario -- --scenario smoke --seed 42
pnpm scenario -- --scenario 4 --seed 42
pnpm scenario -- --scenario 10 --seed 42

# Scaled-down load test (requires k6)
k6 run tests/load/result-lookups.k6.js
```

## Scaling Workers Independently

```bash
docker-compose up -d --scale examination-worker=3 --scale evaluation-worker=2 --scale notification-worker=2
```

## Synthetic Demo Accounts (Local Development Only)

Seeded idempotently on `application-service` startup (`ENABLE_TEST_CONTROLS` / local `.env`; synthetic test data, zero real credentials):

| Role | Email | Password | Portal Route |
|---|---|---|---|
| `CANDIDATE` | `demo.candidate@parikshahub.test` | `Candidate@2026` | `/candidate` |
| `CONTROLLER` | `controller@parikshahub.test` | `Controller@2026` | `/controller` |
| `SCANNING_OPERATOR` | `scanner@parikshahub.test` | `Scanner@2026` | `/scanning-hub` |
| `EVALUATOR` | `evaluator@parikshahub.test` | `Evaluator@2026` | `/evaluation` |

Note: QR verification URLs default to `PUBLIC_VERIFY_BASE_URL=http://localhost:8080` (`/verify/:qrToken`). Internal clock/fault controls (`/internal/clock/*`, `/internal/faults/*`) require `X-Test-Control-Token` and are never embedded into the frontend bundle.

## Documentation Index

- [Solution Document](docs/solution.md) — derived requirements, resolved conflicts, architecture diagram, scenarios status, and limitations
- [Architecture Decision Records](docs/decisions/) — key engineering decisions, alternatives, and trade-offs
- [Interface Specification (OpenAPI)](docs/openapi.yaml) — public and department HTTP APIs
- [Event & Queue Catalogue](docs/events.md) — domain events, schemas, routing, retries, and DLQ behavior
- [Operations Document](docs/operations.md) — deployment, admit-card/result-day scaling, bottlenecks, and cost model
