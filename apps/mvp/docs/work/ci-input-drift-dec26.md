---
title: Explain differences between CI shard inputs
status: done
area: ci
owner: release-evidence-dec26
updated: 2026-12-26
links:
  - packages/smithers/build/build-cli/src/Cli.ts
  - packages/smithers/build/build-cli/src/internal/ShardInputs.ts
  - packages/smithers/build/build-cli/test/ShardInputs.test.ts
  - packages/smithers/build/build-cli/test/CiShard.test.ts
  - .smithers/flows/evidence/state/WorkspaceResults.ts
  - .smithers/flows/evidence/state/state.test.mjs
  - .smithers/flows/evidence/state/CLI.md
---

Measure when identical labels produce different keys across Linux runners.
Keep the cache identity and admission rules intact. Carry only aggregate
content fingerprints in local sharded CI reports.

The same CI library ran with five different keys across five Linux shards
on one revision. Two local plans agreed on all 107 nodes. Capture the
content fingerprints of direct executables and installed trees when the
planned and executed keys match. Never infer a cause from a label alone.

The command suite verifies a sharded results file and the portable reader
tests partial and contradictory receipts. The generated target index picks
up the helper. Across the 54 packages only its internal declaration was
added. Read the next complete set of reports before attributing any
historical cache miss to a particular input.
