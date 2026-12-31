---
title: Resolve the repaired jj executable from a native working directory
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/smithers/flows/jj/test/NodeJjVersion.test.ts
---

Windows failed the real status call after the fixture restored jj.exe.
Use the host path service for the Node spawner. Keep all four layer
variants, the initial rejection and the successful retry.

All 35 version cases passed on macOS. Running this file alone leaves
the package-wide coverage requirement unsatisfied. The original
failure still needs confirmation on a Windows runner.
