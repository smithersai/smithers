---
"smithers-ci": patch
---

`smithers-ci apply --check --json` now reports unscheduled steps for each
job and matrix variant. Its target map includes only labels selected on
compatible workflow runners, so a Windows declaration can no longer count
as a scheduled check in a Linux-only workflow.
