# ADR-001: Service Boundaries and Isolated PostgreSQL Databases

## Status
Accepted

## Context
ParikshaHub spans candidate applications/payments, examination centre allocation/admit cards, OMR evaluation/normalisation, result publication/read models, and multi-channel notifications. The assessment requires at least 3 services and 2 worker types, with zero cross-service database access.

## Decision
Partition the system into 5 domain services (`application-service`, `examination-service`, `evaluation-service`, `result-service`, `notification-service`), 3 scalable worker processes (`examination-worker`, `evaluation-worker`, `notification-worker`), and 1 testing-gated `simulators` service. Run a single PostgreSQL 16 container hosting 5 separate databases (`app_db`, `exam_db`, `eval_db`, `result_db`, `notify_db`), each owned by a dedicated least-privilege PostgreSQL user whose `PUBLIC` privileges are revoked.

## Alternatives Considered
1. **3-service collapse**: Fewer deployments, but blurs payment ledger boundaries with exam scheduling or result read models.
2. **5 separate PostgreSQL containers**: Stronger OS-level isolation, but adds heavy memory/CPU overhead in local Docker Compose without adding meaningful architectural difference over distinct DBs + distinct roles.

## Trade-offs & Limitations
- Logical DB isolation inside one Postgres instance enforces data-ownership boundaries at SQL/connection level while keeping local startup fast.
- Cross-service queries must happen via events/read models or explicit HTTP APIs, introducing eventual consistency that must be handled explicitly.
