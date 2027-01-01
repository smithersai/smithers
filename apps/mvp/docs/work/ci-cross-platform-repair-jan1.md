---
title: Restore factory and target drift checks after new agent and workflow changes
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - .smithers/factory.json
  - .smithers/target-index.json
  - packages/smithers/flows/capability/test/PolicyReduction.test.ts
---

Check both generated views against the same checkout, run the formatter
and verify platform regressions against the current source.

The catalog description for the predictive benchmark missed chain evaluation.
Eight new CI source files were absent from the declaration-derived index.
Regenerating the two targets preserved all 3,035 labels. Only jsdocTree,
reviewDocsAgainstCode and reviewJsdocAgainstCode changed their file lists.
The capability policy table also needed formatting.

The original checks reported both stale files and the unformatted test.
The corrected Smithers invocation passed all 69 selected targets, including
the factory projection, target index, flow coverage and capability formatter.
All 1,297 capability cases passed with full line, statement, function and
branch coverage on the Pro. The contributor guide now explains how to
regenerate and inspect the app's factory catalog alongside the target index.
