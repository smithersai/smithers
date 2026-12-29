---
"smithers-ci": patch
---

`smithers-ci replay` no longer reads the size of every machine without a pause while jobs run. After each walk of its folder it rests for twenty times as long as the walk took, at least two seconds and at most a minute, unless a tenth of the most it held was taken from the disk since. Free space is still checked every two seconds.
