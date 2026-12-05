# ADR-004: Virtual Clock and Simulator Authorization Controls

## Status
Accepted

## Context
The assessment requires testable time-dependent deadlines (e.g., scheduled result publication minute) via an injectable clock and fault-injection switches on vendor simulators. Exposing those controls publicly in production would allow attackers to manipulate publication gates or inject vendor failures.

## Decision
1. Implement `InjectableClock` supporting `CLOCK_MODE=system|virtual`, synchronized across services via Redis (`parikshahub:system:virtual_clock_iso`).
2. Gate both `/internal/clock/*` and `/internal/faults/*` behind **two independent checks**: `ENABLE_TEST_CONTROLS=true` AND timing-safe verification of `X-Test-Control-Token` against `TEST_CONTROL_TOKEN`.
3. Production deployments must set `ENABLE_TEST_CONTROLS=false` and `CLOCK_MODE=system`.

## Alternatives Considered
1. **Unauthenticated test endpoints**: Dangerous if deployed to a public URL (deliverable #6).
2. **Compile-time test builds**: Prevents running the scenario runner against the standard containerized stack.

## Trade-offs & Limitations
- Requires test runners and the simulator UI to supply `X-Test-Control-Token` when running in authorized test environments.
