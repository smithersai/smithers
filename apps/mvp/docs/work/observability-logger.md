---
title: Preserve request failures and trace context in telemetry
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/observability/docs/README.md]
---

Fetch timeouts count as network failures. A caller can still cancel a request
without recording a failure. Structured logs keep partial trace context from
the caller without mixing in ids from an unrelated span.

The relay preserves large decimal integers sent as strings and subtracts
complete nanosecond timestamps before converting a duration to milliseconds.
The registry keeps its eight documented handles.

Verified with in-memory fetch failures, structured log records and OTLP
requests. The checks use an isolated metric registry and a single test worker.
