---
title: Verify machine ownership and byte-exact jj rollback on fresh workers
status: done
owner: codex-dx
area: build
updated: 2026-12-29
links:
  - packages/smithers/build/build-cli/test/ObservedRights.test.ts
  - packages/smithers/build/build-cli/test/PackageTree.test.ts
  - packages/smithers/build/build-cli/src/internal/ObservedReads.ts
---

The rights regression now runs two machines against one private test
directory in `/tmp`. Other workers can no longer create a false conflict.
The test checks both refusals and actual filenames. The production runner
still checks the entire host temporary directory.

Exercise a denied owner probe, the second command failing after the
recorded attempt succeeds, and both sides of the producer invalidations.
Keep a Git store with no readable jj checkout separate from a missing
store. Verify that rollback restores the original LF bytes under each
Windows Git setting without changing the user's Git configuration.

Run `smthrs test //packages/smithers/build/build-cli:test` on Linux with
both recorders. A focused Vitest run can confirm the relevant branch
counts. Only the complete suite can establish package coverage.
