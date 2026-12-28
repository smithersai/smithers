---
"@smthrs/errors": patch
---

A `SmithersError` built by an untyped caller with a missing or non-string
summary no longer throws a `TypeError` that hides the failure being reported.
`undefined` and `null` give an empty summary; other values become strings.
