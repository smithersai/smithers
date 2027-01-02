---
title: Defer local tool discovery until a tree or runner needs it
status: done
area: build
owner: codex-chat-review
updated: 2027-01-01
links:
  - packages/ci/src/api/LocalHost.ts
  - packages/ci/src/adapters/Observation.ts
  - https://github.com/smithersai/smithers/actions/runs/53192228711/job/164724738084
---

A new local client probed all ten tools even for a plain package script. With a fresh state directory the pnpm
version probe took 4.2 to 5 seconds on the mini. Each client now discovers versions once, on its first workflow,
implied manifest check or request to run checks. An explicit host tool map still wins. Every tree is evaluated
independently so an earlier package-only tree cannot hide a later missing tool.

The unchanged 30-start P41 test went from a 90-second timeout to 46.27 seconds. First progress p95 was 1.21 seconds.
The four host and observation suites passed 77 tests. The 16 observation cases passed again with explicit
precedence coverage. Filtered runs alone do not cover the entire shard. Type checking, lint, formatting and
48 API and consumer tests passed. The only emitted change here is the optional discovery effect on the observation
options. The full baseline comparison also reports unrelated changes to harness fences, CI inventory, native
decomposition, steps and replay declarations. Those entries are outside this change.

A mixed package and Cargo fixture previously started discovery even though the root test suppressed Cargo.
Only applicable implied checks now trigger discovery on trees without workflows. The inventory parser still
recognizes placeholder scripts, so they do not hide missing tools. Explicit tools retain precedence.

A second regression reproduced a failed discovery persisting into the next repair. A one-shot failure of the
operating system's temporary directory lookup exercises a probe startup defect. An absent executable would
produce a valid inventory. The first job still reports the failure, the next job can retry, and subsequent
jobs reuse the successful inventory. The test restores the operating system binding before closing the client.

All 78 cases in LocalHost, Observation, HostTools and Workflows passed together. The filtered run fell below
the package's 100% coverage requirement. Both type checks, source lint and package formatting passed.
