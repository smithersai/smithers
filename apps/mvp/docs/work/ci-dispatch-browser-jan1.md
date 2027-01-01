---
title: Test emitted factory dispatch and run the Chromium access checks
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/ci/scripts/build-launcher.test.mjs
  - packages/ci/test/stage7/Access.test.ts
---

Reproduce Linux launcherBuild and testPinRegister on the current tree. Cover each emitted dispatch path and exercise the browser checks using the Chromium installed by CI.

Reproduced the ten-import expectation against eleven real imports. The
launcher test now checks every emitted module in order, including both
branches that import Check and the new FactoryCli dispatch.

CI already installs Chromium. Access now uses that browser by default and
honors an explicit executable. Missing Chromium fails setup. Move the eight
cases from the surviving pins to the mandatory checks described in
[test-pins.md](../../../../packages/repo-targets/contracts/test-pins.md).

All 26 launcher and register cases passed. The access evaluation at seed
6301 reported 21 passed, zero failed and zero missing. Direct Vitest on
that one file ran all 21 and fell short of the package coverage thresholds.
The package test typecheck, configured source lint and dprint check passed.
