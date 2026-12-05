# ParikshaHub — Operations Document

> **Foundation Baseline**: Will be populated with measured k6 load-test saturation points, queue drain telemetry, and final deployment topology as business modules and load tests complete.

## 1. Container & Service Topology

- **PostgreSQL 16 (`postgres`)**: Hosts 5 strictly isolated databases (`app_db`, `exam_db`, `eval_db`, `result_db`, `notify_db`) with separate per-service credentials.
- **RabbitMQ 3.13 (`rabbitmq`)**: Durable topic exchange `parikshahub.events` and dead-letter exchange `parikshahub.dlx` with per-queue `.dlq` queues.
- **Redis 7 (`redis`)**: Result read-model cache, rate-limiter counters, and synchronized virtual clock store in test environments.
- **RustFS (`s3`)**: Local S3-compatible storage (`rustfs/rustfs:latest`, Apache 2.0) for buckets `parikshahub-sheets`, `parikshahub-admit-cards`, and `parikshahub-photos`, auto-provisioned idempotently on service startup.
- **Independent Scalable Workers**: `examination-worker`, `evaluation-worker`, `notification-worker`.

## 2. Scaling & Bottleneck Analysis (Design Baseline)

- **Admit Card Release (900k PDFs / 48h ≈ 5.2 req/sec avg, bursty)**:
  - Urgent single-card regenerations (photo update / centre cancellation) use RabbitMQ priority `9` (`x-max-priority: 10`), jumping ahead of priority `1` bulk generation jobs.
- **Result Day (2M lookups / first hour ≈ 556 req/sec avg, ~2,500+ peak req/sec)**:
  - `result-service` serves lookups from Redis + `result_db` read models without calling `evaluation-service` or `examination-service`.
- **Notifications (900k / 30 min = 500 msg/sec needed vs. 100 SMS/sec vendor cap)**:
  - SMS alone takes 2.5 hours; WhatsApp absorbs overflow and silent-drop fallbacks.

## 3. Monitoring, Alerts & Rough Cost Model

*(To be finalized after deployment and k6 load testing.)*
