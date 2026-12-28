---
title: Declare the box replay script in the replay test batch
status: done
area: ci
owner: codex-release
updated: 2026-12-26
links:
  - packages/ci/PACKAGE.ts
  - packages/ci/test/replay/BoxCollection.test.ts
  - packages/ci/test/testPartsIsolation.test.ts
---

[Linux shard 4](https://github.com/smithersai/smithers/actions/runs/52024131015/job/160855057414)
reported a discarded attempt at BoxCollection.test.ts line 63. The batch
is named for Asked.test.ts and includes seven other files. Its recorded
discarded attempt took 226 seconds. Recheck the whole batch on GitHub
before attributing any wall-time savings to this change.

The launcher copies box-replay.sh before starting a box. In a disposable
Linux VM, expose only the declared launcher files under scripts/ and run
BoxCollection with its local stand-in. With just the JavaScript launcher,
two tests passed and the stop test returned 4 instead of 17. Adding the
shell script let all three pass. The isolation test now verifies both files
in testReplay and testRest and excludes both in testCli and testNative.

On Linux arm64, 56 focused tests passed. The eight files selected by
the real plan passed 38 cases with the same optional uvx case skipped
as on the hosted runner. These focused runs used Vitest without collecting
coverage. The generated coverage gate remains enabled. The Smithers
check, lint, format, docs, workflow and index run passed all 121 rows.
