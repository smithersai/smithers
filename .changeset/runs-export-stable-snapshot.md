---
"@smthrs/cli": patch
---

`smthrs runs export` now refuses a copy if a worker commits changes during export. Wait for work to settle, then export again.
