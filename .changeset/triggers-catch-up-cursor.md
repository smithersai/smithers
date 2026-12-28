---
"@smthrs/triggers": patch
---

Retry a failed catch-up claim before a later occurrence can advance the trigger's last fire past it. Editing a schedule also respects the original registration time, so earlier boundaries cannot run or consume the catch-up allowance.
