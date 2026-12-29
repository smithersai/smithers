---
title: Include VibeLang sources in build inputs and check Cloud tools
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - ../../../../packages/repo-targets/contracts/vibelang-inputs.test.mjs
---

A target can read a VibeLang file and miss edits to it if its input glob
only names TypeScript. Check the target index against tracked siblings and
follow declared dependencies. Keep the Cloud image, local gate runner,
recorder and RPC workspace tests in the required package run.

The contract caught missing source inputs and now checks both a complete
checkout and the build sandbox. All 18 wiring tests and the three new
targets passed on Linux. The generated index and workflow agree.
