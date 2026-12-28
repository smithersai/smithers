---
title: Reliable alert delivery, OTLP accounting and flow dashboards
status: done
area: observability
owner: codex-observability
updated: 2026-12-27
links: [../observability.md, ../features/ci-monitoring.md]
---

Keep healthy alert destinations current during a partial outage, account for rejected telemetry, and keep failed flows visible on the usage dashboard.

## Verification

- Real SQLite outbox with 20 transitions, a restart after eight, independent email delivery and ordered webhook recovery. The canary state, runner and durability suites passed 33 tests.
- The exporter and relay passed 103 focused tests. V8 measured all statements, branches, functions and lines of the four changed transport modules. Responses can report rejected records without prompting a resend.
- Five dashboard contract tests and all eleven instant queries passed. The disposable Loki 3.7.11 fixture reproduced a missing failed flow and a false 50% success rate before the fix. [Replay instructions](../../ops/grafana/README.md#validate-the-queries-with-loki).
