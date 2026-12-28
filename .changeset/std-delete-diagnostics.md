---
"@smthrs/std": patch
---

`ApplyPatch` reports a delete that failed for a reason other than a missing file as `command_failed`. A `Bash` command stopped by its timeout refreshes language server diagnostics.
