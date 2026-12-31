---
title: Keep real workspace grants consistent across engine transports
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/flows/engine-store/test/CapabilityCeiling.integration.test.ts
  - packages/smithers/flows/engine-store/test/fixtures/remote-ceiling-engine.ts
  - packages/smithers/flows/engine-store/test/RemoteCapabilityCeiling.test.ts
---

Construct grants and narrower caller ceilings with the same path
separator the guarded host uses. A slash between a Windows root and
the wildcard denied even the positive controls. The direct and remote
SQLite suites passed all 30 cases locally, including out-of-scope
denials, restart and cancellation. Windows and Postgres need CI.
