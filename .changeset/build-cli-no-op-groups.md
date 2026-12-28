---
"@smthrs/build-cli": patch
---

A target that a group waits for is answered from the cache when the group runs only `:`. Such a `Shell.Build` names
several builds and checks at once and reads no file another target left. In a workspace `smithers-ci setup --bun` wrote,
the group over every package's lint or build made each of them run again.
