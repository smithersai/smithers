---
"@smthrs/build-cli": patch
"@smthrs/build": patch
---

Put back what an answered install left in less time. An archive of 2,048 files or more is now written in sections, the directories first and then the files in three runs, which are listed and unpacked at once. It is still one ordinary archive, which an earlier version unpacks from its start. zustand's `node_modules` unpacks in 0.6 s in place of 1.1 s on a four-core machine.
