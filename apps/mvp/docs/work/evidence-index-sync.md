---
title: Synchronize evidence verification inputs in the target index
status: done
area: ci
owner: Codex
updated: 2026-12-27
links: [../../../../.smithers/target-index.json]
---

Check the Lean target after adding the decision and workflow comparisons.

The per-commit drift job found missing inputs for //:verifyLean. Re-evaluating
the previous declaration reproduced the six existing inputs. The current
declaration adds nine paths. TargetIndex.render preserved the other 2,882
rows byte for byte. The focused generation used the input mapping in the
build CLI. The whole-workspace check runs in the hosted drift job.
