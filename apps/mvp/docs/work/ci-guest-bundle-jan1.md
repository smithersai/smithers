---
title: Verify sandbox diff overflow at the guest boundary
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/smithers/flows/platform-node/src/internal/SandboxedFlowGuest.ts
  - packages/smithers/flows/platform-node/test/PlatformNodeWave9FinalBoost.fuzz.test.ts
---

Measure which package imports reach the guest bundle and keep real guest
execution, fuzz seeds and existing deadlines intact.

Importing individual subpaths reduced bundle inputs from 594 to 591 without
a consistent time saving. Leave the production bundle unchanged. The test
provider now distinguishes revision resolution and patch capture by their
actual environment, and an oversized patch must fail with `diff_overflow`.
The previous assertion accepted either success or failure.

Ran the complete platform-node suite on macOS at the existing limits.
1,812 passed with 32 skips and 100% coverage in every category.
