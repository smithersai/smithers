---
title: Overlap independent installed consumer checks
status: done
area: ci
owner: release-evidence-dec26
updated: 2026-12-26
links:
  - .smithers/flows/release/smoke-release.mjs
  - .smithers/flows/release/release-process.mjs
  - .smithers/flows/release/release-process.test.mjs
---

Measure the installed consumer checks on the same candidate bytes.
Keep package integrity, isolated installs, helper checks, deadlines and
receipt requirements intact. Test both constrained and parallel execution.

The all-peers project finishes dependency writes and validates its native
helpers before it can overlap isolated consumers. Each manager still works
serially in its shared store. The isolated CLI handshake always starts
with private empty caches. Both projects must finish before cleanup and
pass before a receipt. Failure in either prevents the receipt.

Each project can run two managers. Require four package slots (at least
four cores and 8 GiB available memory) and 6 GiB free on the temporary
volume to overlap. This is an admission heuristic, not a disk reservation.
Use the serial path if space cannot be measured. Time the outer installed
consumer checks phase separately from its overlapping children.

Run `node .smithers/flows/release/smoke-release.mjs <pack-directory>` on
the matching source revision. For comparison use separate disposable
copies with identical tarball digests, toolchains and empty caches.
Compare receipt identity, every consumer profile and both CLI handshakes
before comparing wall times. An older package paired with a newer API
fixture can correctly fail even if its original release passed.
