---
title: Explain missed reuse in the five-commit npm replay
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - packages/ci/test/cli/observed.test.ts
  - packages/ci/test/cli/observedFixture.ts
---

Two Linux attempts reached different failing cache-hit assertions.
Preserve all five verdicts, the exact step totals and the hit floors.
Expose the affected commit's per-step reasons and exercise the real
CLI in a clean Linux VM with strace.

The assertion now reports the subject, step, reason and retention
decision. It caught a missing smthrs-observe guard in a fresh Linux
VM. After building the required recorder with the pinned Zig, all seven
replays passed, including three with the runner's npm 11.16.0. A single
CLI test does not satisfy package coverage. The intermittent hosted
miss has not been reproduced with the recorder in place.
