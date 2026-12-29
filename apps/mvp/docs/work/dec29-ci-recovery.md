---
title: Keep the December 29 CI checks consistent with the runtime
status: done
area: build
owner: codex-recovery
updated: 2026-12-29
links:
  - .smithers/flows/test/coding-gates.test.ts
  - .smithers/flows/issues/file-tree/resume.test.mjs
  - packages/ci/PACKAGE.ts
  - .smithers/flows/release/fixtures/installed-consumer/release-recovery.mjs
---

Reviewed [six failed jobs](https://github.com/smithersai/smithers/actions/runs/52451795535)
and the next factory run. Host-dependent coding checks stay uncached. Every
replay suite builds the recorder. The script fixture owns stable tool directories,
and the Go cache test uses guarded strace to observe completed system calls.

Both cancellation scenarios passed from source. All five recovery cases passed
on published rc.30 with strict peers. A second resume may report running only
with a matching host and durable handoff. Both crash boundaries and the
competing resume passed against the local issue service fixture.

The four build CLI suites passed 226 cases with two host-dependent skips.
The sandbox, storage and cold-start cases passed 19 checks, including both
database backends. The application planning fixture now declares inputs for
dependent jobs on macOS. All 20 planning tests passed in a Linux sandbox.

These results cover the focused repairs. The full hosted checks and the
external release and infrastructure gates have separate verdicts.
