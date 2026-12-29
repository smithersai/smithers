---
title: Exercise workflow fixtures on their native hosts
status: done
owner: codex-dx
area: build
updated: 2026-12-29
links:
  - packages/smithers/flows/merge-queue/test/JjRepository.test.ts
  - packages/smithers/agent/harness/benchmarks/swebench/fixtures/check-capture.mjs
  - packages/smithers/agent/scorers/test/Scorers.integration.test.ts
---

Keep wiki and repository names slash-separated on every host. A child
that receives a native working directory must resolve it with Node's
path service. The timeout test probes the native PID written by its
own child. It still has three seconds to end the thirty-second wait.

Use Windows' own permission tools. Deny file creation on the disposable
ledger directory only, verify refusal and compare the stored bytes.
Restore access in the finalizer. On POSIX the directory is read-only
for the same attempt.

Run the SWE-bench offline tests against both Git Bash platform names.
The snapshot must remain reachable after the private directory is gone.
The guide still compares all four consecutive diagnostic lines.
