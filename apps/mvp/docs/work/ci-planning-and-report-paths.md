---
title: Check planning inputs and report destinations before replay
status: done
area: ci
owner: Codex
updated: 2026-12-27
links: [../../../../packages/ci/docs/reference/cli.md]
---

Smithers CI checks the runtime before planning runnable targets and reports a
directory passed to `--out` before model evaluation or replay. The planning
copy respects a workflow removed or regenerated in the working tree.
`apply --check` preserves the cache URL and Docker choice in its suggestion.
Coded Node deprecation warnings no longer obscure a planning error.

Six isolated fixture checks and three Lean guards reproduced the defects.
All ten fixture checks and eight Lean guards passed after the fixes. The
checks stopped before launching a build or replay. Full CLI coverage still
depends on the workspace suite.
