---
"@smthrs/std": patch
---

The `test` flow lists every failure when TAP failures share a name. Two
files that each hold a failing `works` used to read as one failure. It also
returns `reruns` and `recovered` for pytest runs that retry, so a flaky pass no
longer looks like a clean one.
