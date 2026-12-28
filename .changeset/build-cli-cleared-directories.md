---
"@smthrs/build-cli": patch
---

A step that starts with `rm -rf dist` and builds `dist` again is reused when a step before it leaves the same `dist`
each time. The directory is held by the names it had, and each file by its bytes, as measured before the run. The first
two runs of such a step still run. A directory the step moves instead of removing still stores nothing reusable.
