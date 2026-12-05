# ParikshaHub

Event-driven government recruitment examination management platform built for the Algohire Technologies Software Engineer (Full Stack) take-home assessment.

> **Status**: Phase 1 Foundation initialized and verified (business modules are implemented incrementally in subsequent phases).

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

Open the web portal at `http://localhost:8080`.

## Running Tests, Scenario Runner, and Load Tests

```bash
# Unit and service foundation tests
pnpm test

# Live container connectivity & virtual-clock sync test (with Docker stack up)
pnpm test:connectivity

# Seeded scenario runner (smoke check on foundation)
pnpm scenario -- --scenario smoke --seed 42

# Scaled-down load test (requires k6)
k6 run tests/load/result-lookups.k6.js
```

## Scaling Workers Independently

```bash
docker-compose up -d --scale examination-worker=3 --scale evaluation-worker=2 --scale notification-worker=2
```

## Demo Logins & Live Deployment

- **Live URL**: *Pending deployment phase*
- **Walkthrough Video**: *Pending final verification phase*
- **Demo Logins**: *Will be seeded with demo exam data in Priority 1 implementation*

## Documentation Index

- [Solution Document](docs/solution.md) — derived requirements, resolved conflicts, architecture diagram, scenarios status, and limitations
- [Architecture Decision Records](docs/decisions/) — key engineering decisions, alternatives, and trade-offs
- [Interface Specification (OpenAPI)](docs/openapi.yaml) — public and department HTTP APIs
- [Event & Queue Catalogue](docs/events.md) — domain events, schemas, routing, retries, and DLQ behavior
- [Operations Document](docs/operations.md) — deployment, admit-card/result-day scaling, bottlenecks, and cost model
