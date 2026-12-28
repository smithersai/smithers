---
"smithers-ci": patch
---

Prediction history survives a crash or a full disk during a write. Smithers CI skips the unfinished record, says how many it skipped, and no longer joins the next record to it.
