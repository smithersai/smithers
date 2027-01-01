---
title: Prove directory flush failure on replacement and replay
status: done
owner: codex-dx
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53175439579/job/164666865907
  - packages/smithers/flows/platform-bun/test/replacement.test.vibe
---

Reach the post-rename and replay directory barriers on every host.
Keep the existing native file refusal, raw durability and replay checks.

The [initial regression](https://github.com/smithersai/smithers/commit/4a1c4d241e58c1588b8ea3c5a4c2af0705db46b6)
checked the combined event log. Verify the events from each attempt
separately so a misplaced flush cannot pass. Check the host's original
permissions on both paths, including the already-published replay.

On macOS the Bun replacement suite passed eight cases and skipped the
two Windows-only cases. Type checking passed. The full Node run passed
157 cases with seven existing skips and 100% on all four coverage metrics.
Two earlier runs retained process-cleanup failures when the host could
not observe descendants in time. No deadline or check changed.
