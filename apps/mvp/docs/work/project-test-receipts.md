---
title: Identify failed Vitest files in project-labelled shell suites
status: done
area: ci
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/build/build-cli/README.md]
---

The CI job named a failed file under a Vitest project, but the workspace
receipt identified only the suite. Retain a file digest for the final
failure and resolve it against the recorded revision.

The observer now recognizes bounded Vitest project labels and reports
the first failing file from shell and Node entrypoint suites. It keeps
the slowest file separate. The two affected suites passed all 101 tests
on Linux, including confinement and retry checks. The same 55 portable
tests passed on macOS. A replay of the CLI cancellation failure identified
the expected test file. Existing receipts without a digest stay unchanged.
