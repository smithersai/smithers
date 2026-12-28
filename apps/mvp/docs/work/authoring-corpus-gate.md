---
title: Authoring dataset rows compile, run, and are gated on both
owner: Claude
area: sdk
status: done
updated: 2026-12-28
links: [../../../../evals/authoring/README.md]
---

Eight of the ten rows called `Node.andThen` with a function, which throws, and the gate stayed green because it checked only imports. Rows 2 to 9 are rewritten as file flows with agent steps instead of stubs, and `corpus.test.ts` typechecks every row and runs it through the real engine with a scripted model. `//evals/authoring:test` now depends on that suite and on the validator's own tests, so CI and the release gates run both.

The validator also rejects repeated JSON keys, unexpanded placeholders, Markdown fences, syntax errors, invalid turn order, repeated rows, and more credential shapes, and it no longer prints a rejected import.

The Fireworks upload and training targets are removed: Fireworks retired dataset creation and managed fine-tuning jobs. A training target on their Training API is not started.
