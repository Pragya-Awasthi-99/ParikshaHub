# ParikshaHub — Operations Document

## 1. Container & Service Topology

- **PostgreSQL 16 (`postgres`)**: Hosts 5 strictly isolated databases (`app_db`, `exam_db`, `eval_db`, `result_db`, `notify_db`) with separate per-service credentials.
- **RabbitMQ 3.13 (`rabbitmq`)**: Durable topic exchange `parikshahub.events`, dead-letter exchange `parikshahub.dlx` with `.dlq` queues, priority queue `q.exam.admit-card` (`x-max-priority: 10`), and bounded retries (`maxRetries`).
- **Redis 7 (`redis`)**: Result read-model cache (`res:pub:<scope>:active`, `res:merit:<pubId>`, `res:roll-scope:<rollNumber>`, `res:roll:<pubId>:<rollNumber>`), and synchronized virtual clock store (`parikshahub:system:virtual_clock_iso`) in test environments.
- **RustFS (`s3`)**: Local S3-compatible storage (`rustfs/rustfs:latest`, Apache 2.0) for buckets `parikshahub-sheets`, `parikshahub-admit-cards`, and `parikshahub-photos`, auto-provisioned idempotently on startup.
- **Services & Independent Workers**: `application-service` (4001), `examination-service` (4002) + `examination-worker`, `evaluation-service` (4003) + `evaluation-worker`, `result-service` (4004), `notification-service` (4005) + `notification-worker`, `simulators` (4010), `web` (8080).

## 2. Scaling, Bottleneck Analysis & Measured Benchmarks

### 2.1 Seat Allocation, Admit Card Release & Priority Queueing
- **Admit Card Release Target (900,000 PDFs / 48h ≈ 5.2 req/s avg, bursty)**:
  - Urgent single-card regenerations triggered by authorised photo updates (`APPLICATION_PHOTO_UPDATED`) publish at RabbitMQ priority `9` (`PRIORITY_LEVELS.URGENT`), jumping ahead of priority `1` (`BULK`) bulk generation jobs inside `q.exam.admit-card`.
  - **Centre Cancellation (`tests/integration/scenario3.test.ts`, live containers)**: Reallocating 900 affected candidates, invalidating old cards/QR tokens, issuing 900 replacement admit cards, and dispatching 900 deduplicated cancellation notifications completed end-to-end in `67.70s` total test runtime while leaving 40 unaffected candidates untouched.

### 2.2 High-Scale Evaluation & Objection Processing
- **Resumable Chunked Scoring (`tests/scale/scoring-300k.test.ts`, observed)**: `300,000` synthetic OMR sheets scored in `4,519ms` (`132,773` evals/s with `10,000` duplicate skips preserved idempotently).
- **Answer Key Objections (`tests/scale/objections-12k.test.ts`, observed)**: `12,000` objections ingested in `4,058ms`; paginated staff query (`limit=50`) returned in `31ms`.

### 2.3 Result-Day Read-Model Load Benchmark (With `evaluation-service` Stopped)
- Executed `tests/load/result-lookup-benchmark.test.ts` (and mirrored in `tests/load/result-lookups.k6.js` for external `k6`) against live `result-service` (`1` replica) + `redis` + `postgres` while `pariskhahub-evaluation-service-1` was **stopped** (`docker stop pariskhahub-evaluation-service-1`):
  - **Concurrency = 20** (4s window): `1,024` requests, **`252.7 RPS`**, `0%` errors, `p50 = 71.38ms`, **`p95 = 131.54ms`**, `p99 = 174.78ms`.
  - **Concurrency = 60** (4s window): `1,595` requests, **`392.0 RPS`**, `0%` errors, `p50 = 138.89ms`, **`p95 = 178.61ms`**, `p99 = 740.21ms`.
  - **Concurrency = 120** (4s window): `1,439` requests, **`338.2 RPS`**, `0%` errors, `p50 = 261.07ms`, `p95 = 435.59ms`, `p99 = 2,711.13ms`.
  - **Concurrency = 240** (4s window): `2,001` requests, **`466.7 RPS`**, `0%` errors, `p50 = 310.22ms`, `p95 = 1,484.64ms`, `p99 = 4,181.98ms`.
- **Container Resource Footprint (`docker stats --no-stream`)**:
  - `pariskhahub-result-service-1`: `11.25%` CPU, `143.8 MiB / 7.7 GiB` RAM
  - `pariskhahub-redis-1`: `0.95%` CPU, `7.71 MiB / 7.7 GiB` RAM
  - `pariskhahub-postgres-1`: `1.39%` CPU, `166.0 MiB / 7.7 GiB` RAM
- **Saturation Point & Scaling Path**:
  - A single Node/Express `result-service` container handles **~250–392 RPS below 200ms p95** (zero errors up to 240 concurrent connections / `466.7 RPS`) with Postgres and Redis lightly loaded (`< 2%` CPU). Single-process HTTP/JWT event-loop queueing saturates latency above ~60–120 concurrent clients.
  - To sustain **2,500+ peak req/s** on result day with `< 200ms` p95: horizontally scale stateless `result-service` behind nginx/ALB (`6–8` replicas with Redis cluster/sentinel) and serve static merit lists via CDN/edge cache headers.

### 2.4 Notifications Throughput SLA Analysis
- **Mathematical Constraint**: `900,000 candidates / 100 SMS/sec = 9,000 seconds = 2.5 hours`, which exceeds a strict 30-minute SLA (`500 msg/sec` required).
- **Mitigation & Fallback**: `notification-worker` throttles outbound SMS below vendor limits (`~90/sec` smooth pacing + `429` `retryAfterMs` backoff), polls delivery receipts, and automatically falls back silently-dropped SMS (2% simulated drop without caller notification) to WhatsApp once via `UNIQUE(candidate_id, event_type, reference_id, channel)`. For full 900k 30-minute SLA compliance, production deploys multi-vendor SMS aggregation (`>= 5` providers at `>= 500 msg/s`) + priority WhatsApp/portal push + staggered regional notification waves.

## 3. Monitoring, Alerts & Test Control Security

- **Structured Observability**: All services emit `pino` JSON logs carrying `correlationId`, plus `/health` (liveness) and `/ready` (DB, RabbitMQ, Redis, S3 dependency readiness).
- **Corrupt OMR Alerting**: `evaluation-service` raises persistent `OperatorAlert` rows (`POST /api/v1/evaluation/alerts/:alertId/acknowledge`) and routes corrupted uploads cleanly to `.dlq` queues without halting healthy sheets.
- **Test Control Gating**: Clock override (`/internal/clock/*`) and simulator fault injection (`/internal/faults/*`) strictly reject requests unless `ENABLE_TEST_CONTROLS=true` AND `X-Test-Control-Token` matches.
