---
"@smthrs/migrate": patch
---

`smthrs migrate` reads the run database of an early Smithers 0.x release and lists its unfinished runs. Before, it reported the database as locked, because those releases recorded no heartbeat or owner. A database that does fail to open is now reported with the reason. The archive instruction names the database your project uses instead of always naming `.smithers/smithers.db`.
