# ParikshaHub — Solution Document

> **Note**: This document tracks derived requirements, conflicts, architectural decisions, and scenario status from foundation through final delivery.

## 1. Architecture Overview

```mermaid
flowchart LR
  Web["React + Vite + Nginx (8080)"] --> AppSvc["application-service (4001)"]
  Web --> ExamSvc["examination-service (4002)"]
  Web --> EvalSvc["evaluation-service (4003)"]
  Web --> ResSvc["result-service (4004)"]
  Web --> NotifSvc["notification-service (4005)"]

  AppSvc --> AppDB[("app_db")]
  ExamSvc --> ExamDB[("exam_db")]
  EvalSvc --> EvalDB[("eval_db")]
  ResSvc --> ResDB[("result_db")]
  NotifSvc --> NotifDB[("notify_db")]

  AppSvc <-->|"Outbox / Topic Events"| RMQ["RabbitMQ (Topic + Priority + DLX)"]
  ExamSvc <-->|"Outbox / Consume"| RMQ
  EvalSvc <-->|"Outbox / Consume"| RMQ
  ResSvc <-->|"Outbox / Consume"| RMQ
  NotifSvc <-->|"Consume"| RMQ

  RMQ --> ExamW["examination-worker (scalable)"]
  RMQ --> EvalW["evaluation-worker (scalable)"]
  RMQ --> NotifW["notification-worker (scalable)"]

  ExamSvc --> S3[("RustFS S3")]
  EvalSvc --> S3
  ResSvc --> Redis[("Redis Read Cache & Clock")]
  NotifW --> Sim["External Simulators (4010)"]
  AppSvc --> Sim
```

## 2. Derived Requirements, Conflicts & Decisions

1. **Duplicate Payment Prevention (ADR-002 / Architecture Rule)**: Duplicate payment captures are prevented before capture via idempotency keys, single-active-intent locks, and DB uniqueness constraints rather than relying on post-hoc refunds. Gateway callback vs. status-query disagreements are resolved via reconciliation without issuing duplicate charges.
2. **Seat Capacity Validation (Scenario 2 & 3)**: Capacity validation verifies total centre-shift seats and accessibility quotas (ground-floor, scribe) against demand before allocation rather than reserving an arbitrary fixed percentage (e.g. 10%). Cancellations relocate affected candidates deterministically without disturbing unaffected allocations.
3. **Public QR Privacy (Invariant 8 & 10)**: Public QR verification returns only non-PII validity status (`valid`, `status`, `cardVersion`, `centreCode`, `shiftCode`). Candidate PII, photos, and answer sheets remain strictly restricted.
4. **Notification Throughput Limitation (Scenario 13)**: A single SMS vendor capped at `100 msg/sec` can send at most `180,000` messages in 30 minutes, vs. `900,000` result notifications required within 30 minutes (`2.5 hours` over SMS alone). ParikshaHub documents this physical bottleneck and handles it with token-bucket rate limiting, WhatsApp routing/overflow, and silent-drop fallback without per-channel duplicates.
5. **Testing Controls Isolation**: Virtual clock (`/internal/clock/*`) and simulator fault-injection (`/internal/faults/*`) routes are disabled unless `ENABLE_TEST_CONTROLS=true` and requests carry a matching `X-Test-Control-Token`.

## 3. Decision Records Index

- [ADR-001: Service Boundaries and Isolated Databases](decisions/ADR-001-service-boundaries-and-isolated-databases.md)
- [ADR-002: RabbitMQ, Transactional Outbox, and Idempotent Consumers](decisions/ADR-002-rabbitmq-outbox-and-idempotent-consumers.md)
- [ADR-003: Node.js 22 LTS and Prisma Stack](decisions/ADR-003-nodejs-22-lts-and-prisma-stack.md)
- [ADR-004: Virtual Clock and Simulator Authorization](decisions/ADR-004-virtual-clock-and-simulator-authorization.md)
- [ADR-005: Public QR Privacy and Notification Throughput](decisions/ADR-005-qr-privacy-and-notification-throughput.md)

## 4. Scenario Status Matrix

| Scenario | Status | Notes |
|---|---|---|
| `smoke` (Foundation) | Implemented & Verified | Verifies readiness, DB isolation, Redis clock sync, and gated fault controls |
| 1 (Payment reliability) | Implemented & Verified | ₹500 fee / `SC`/`ST`/`PWD` waiver, idempotency, `PENDING_GATEWAY` timeout hold, 1hr virtual-clock delayed callback dedup, conflict reconciliation, Outbox (`tests/integration/scenario1.test.ts`, `--scenario 1 --seed 42`) |
| 2–18 (Remaining Scenarios) | Planned | Prioritized in Phases 2–4 (Next: Scenario 2 deterministic seat allocation) |
