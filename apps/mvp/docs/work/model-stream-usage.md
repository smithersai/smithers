---
title: Preserve Anthropic token counts and close interrupted calls
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/agent/model/docs/api.md]
---

The Anthropic adapter preserves earlier input counts when a later report
contains null. An explicit zero still replaces the previous count. Null
error details leave the provider's message available for classification.

Empty system text is dropped before choosing a cache marker. Deferred
tool references survive even if their result has no text. A stream halt
closes incomplete calls once, including calls whose blocks already stopped.
Late fragments cannot reopen those blocks.

Eight regressions failed on the original source. The focused offline run
passed 235 tests. One route preparation test was excluded. The adapter and
tool stream both reached 100% line, statement, function and branch coverage.
