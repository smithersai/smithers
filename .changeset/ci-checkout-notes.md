---
"smithers-ci": patch
---

Smithers CI now reports when a workflow explicitly requests credential persistence and the generated checkout disables it.
A checkout that already sets `persist-credentials: false` no longer gets a warning about that setting.
