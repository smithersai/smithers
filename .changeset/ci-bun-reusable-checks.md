---
"smithers-ci": patch
---

A build in a workspace `smithers-ci setup --bun` writes runs again when its package changes. The generated tasks named
their sources with a glob that holds no file of another package, so an edited package kept its key and a build no other
build waited for could be restored from before the edit. Run setup again to update an existing workspace.

Such a workspace can also reuse a passing lint or test. List it under `reusable` in `.smithers/build.json`, with the
files it reads outside its package under `inputs`. Turbo reuses such a task when its configuration names no outputs, and
a migrated workspace ran it every time.
