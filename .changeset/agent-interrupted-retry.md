---
"@smthrs/agent": patch
---

`runs retry` refuses a run when an interrupted action has no recorded outcome.
This prevents retrying an earlier step from repeating completed writes.
