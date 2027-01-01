---
title: Keep older inventory steps and replay records readable
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/ci/test/generate/ScheduleAndOverhead.test.ts
  - packages/ci/test/report/Round2.test.ts
  - apps/mvp/docs/work/ci-compat-jan1.md
---

The declarations allow previous and current readers to exchange inventory
steps and replay commits. Exercise the actual decoders as well. A step that
omits scheduling flags keeps them absent. Each flag must be a Boolean. A
split needs names and a successful status for each target. A failed target
cannot serve as evidence for a completed step.

All 21 selected generator, replay and report cases passed. The focused run
did not meet package-wide coverage. Test typechecking, formatting, 15 API
checks and 33 consumer tests passed. The independently rebuilt declaration
surface matched the reviewed baseline across all 54 packages.
