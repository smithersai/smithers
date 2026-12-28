---
"@smthrs/build-cli": patch
---

Reduce the time spent exporting a CI checkout with many small files through `SMTHRS_KEEP_MACHINES`. The export still makes independent copies and preserves file modes, timestamps and link targets.
