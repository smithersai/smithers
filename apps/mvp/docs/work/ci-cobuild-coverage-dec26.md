---
title: Verify cooperative build policy and installed tree reuse
status: done
area: ci
owner: codex-release
updated: 2026-12-26
links:
  - packages/smithers/build/build-cli/test/CobuildProtocolAndStore.test.ts
  - packages/smithers/build/build-cli/test/InstalledTree.test.ts
---

[Build CLI on Linux](https://github.com/smithersai/smithers/actions/runs/52024131015/job/160855057568)
passed its assertions but missed the coverage gate. Exercise untested
protocol, policy and installed tree paths within the existing suites.

An idle thread stayed in the installed tree pool after it exited. The
next scan sent work to the stopped thread. Its reply never arrived.
Every exit now retires the thread and rejects any pending scans.
The pool fills the vacant slot on demand. Each worker gets at least
one unit because the pool size is bounded by the number of units.

Verify an idle exit, two outstanding scans, an unmatched reply, read
errors and recovery with real workers. Wait for the filesystem clock
to advance before testing precise file changes. A fixed 25 ms wait
failed on a volume with one-second timestamps.

The two focused suites passed 96 tests on macOS and Linux arm64.
V8 reported 100% of statements, branches, functions and lines in
CobuildPolicy, CobuildProtocol and InstalledTree. The full Build CLI
coverage gate is unchanged and still needs a passing hosted run.
Smithers passed 101 local checks, including types, lint, format, import
rules, repository conformance, contracts and the target index.
