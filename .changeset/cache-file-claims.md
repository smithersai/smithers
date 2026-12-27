---
"@smthrs/build-cli": patch
---

Preserve another build's lock after a failed write and reuse file creation
results only when the original machine home proves the file was absent.
