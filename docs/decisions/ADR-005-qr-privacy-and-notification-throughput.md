# ADR-005: Public QR Privacy and Notification Throughput Assumptions

## Status
Accepted

## Context
1. Admit card QR codes must be checkable by anyone (Invariant 8 / Facts), while Invariant 10 forbids exposing another candidate's personal details, photo, or answer sheet.
2. Result day requires ~900,000 notifications within 30 minutes, yet the SMS vendor is capped at `100 msg/sec` (`180,000` messages in 30 minutes) and silently drops ~2%.

## Decision
1. **QR Minimal Exposure**: Public QR verification returns only `{ valid, status, cardVersion, centreCode, shiftCode }` — no name, DOB, address, photo, or answer sheet.
2. **Capacity Validation**: Validate total and accessible (ground-floor, scribe) centre-shift capacity directly against demand rather than reserving an arbitrary 10% buffer.
3. **Notification Throughput Strategy**: Explicitly document that `900,000` SMS in 30 minutes is mathematically impossible through a `100/sec` vendor (`2.5 hours` minimum). Use SMS up to its token-bucket rate limit, route overflow/high-priority traffic via WhatsApp, and trigger WhatsApp fallback on silent SMS drops with per-`(candidateId, eventType, channel)` deduplication.

## Alternatives Considered
1. **Ignoring the 100/s vs 900k/30m math**: Would misrepresent vendor capabilities and fail live operational scrutiny.
2. **Returning candidate name/photo on unauthenticated QR scans**: Violates Invariant 10 privacy guarantee.

## Trade-offs & Limitations
- Full 900k delivery within 30 minutes requires WhatsApp capacity to absorb at least `720,000+` messages (or multi-vendor SMS aggregation in production).
