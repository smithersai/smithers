---
title: Make the CLI library build reusable inside the Linux sandbox
status: done
area: ci
owner: release-evidence-dec26
updated: 2026-12-26
links:
  - packages/smithers/PACKAGE.ts
---

Reproduce the confined build failure, identify any missing inputs and verify
a fresh build followed by a Smithers cache hit. Keep all release checks.

The TUI imports workspace packages outside the CLI manifest. Follow its
dependency graph too, sharing the existing groups and excluding the CLI
itself. Both bundle emitters now clear the contents of their output mounts
without deleting the mounts or following stale links.

To reproduce on Linux, run `smthrs build //packages/smithers:lib --verbose`
with an empty cache. Check that the library ran without a confinement retry.
Move the generated output aside and repeat. Compare every restored file,
then edit a TUI dependency and check that the library rebuilds. Revert the
edit and verify that the original result is reused.
