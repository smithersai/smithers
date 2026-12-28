---
"@smthrs/triggers": patch
---

Recover a superseding reservation without cancelling a predecessor that already finished. Claiming older buffered work keeps any newer occurrence recovered during the claim pending. The in-memory store now matches SQL when multiple triggers share a run ID.
