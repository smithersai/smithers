---
title: Batch npm dry runs for the published documentation gate
status: done
area: ci
owner: Codex
updated: 2026-12-27
links:
  - .smithers/flows/docs-sync/package-docs.test.mjs
  - .smithers/flows/docs-sync/pack-reports.test.mjs
---

Compare every dry-run report with the one-package invocation on the same
checkout. Preserve the real package inventory, README, documentation and
retired-host checks. Reject incomplete or ambiguous npm output.

npm loads an installed dependency tree for each directory. Stage the libraries
once without node_modules when no package bundles dependencies. Keep scripts
disabled and use four or fewer concurrent offline pack processes.

On c3d4d9691a with npm 11.16.0 on macOS, one run of the tarball check took
108.477 s with separate invocations, 83.456 s with batches alone and 8.730 s
including staging and cleanup. The same 54 complete JSON reports matched by
name across all three runs, including integrity and 3,297 file records. These
are local measurements on a RAM volume. Hosted queue and build time are separate.
