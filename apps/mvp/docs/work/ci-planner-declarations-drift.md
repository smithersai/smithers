---
title: Keep package commands executable through declaration checks
status: done
area: build
owner: codex-dx
updated: 2026-12-27
links:
  - https://github.com/smithersai/smithers/actions/runs/52185849105/job/161373846681
---

The shell constructor resolves a concrete command. Its earlier public return
type allowed deferred values even before the planner had introduced them.
The new type exposes the four fields the constructor actually returns. Package
manager commands always begin with an executable, including after a Biome
glob expands to zero paths. The planner no longer needs casts to read them.

Reviewed the two changed public signatures in `PackageManager.d.ts` and
`Shell.d.ts`. Both narrow the output to match existing runtime behavior.
The declaration check matched all 54 packages after recording those signatures.
The target and build CLI type checks passed. The site generator also refreshed
the engine store and journal pages. All 51 generated API pages verified.
