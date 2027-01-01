---
title: Keep the CLI compile cache across test launches
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/smithers/test/CliChildCaches.test.ts
---

Trace the Linux CLI suite timeout through the child environments and enforce
consistent cache propagation while preserving coverage and deadlines.

The Linux run spent 3,316 seconds in the CLI suite and exceeded the 55-minute
budget. The slowest suites had already moved to the shared helpers. Another
28 test files now pass their existing environment through childEnvironment
or spawnNodeSync. Measured children and explicit opt-outs retain their
cache disablement. Runtime tests check both branches of a measured probe.

CliChildCaches now checks direct Node launches of the source CLI and the
packaged launcher in top-level test files. It follows local argument and
environment references and reports a second launch that bypasses the helper.
Two opt-in live checks keep their existing exact environment lists.

On the Pro, all 30 selected files passed with 176 tests and six existing
installed-Codex cases skipped. The five cache checks passed independently.
The CLI test typecheck passed. The focused runs fell below the full CLI
coverage requirements. The Linux suite still needs a hosted timing result.
