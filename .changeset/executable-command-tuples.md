---
"@smthrs/targets": patch
"@smthrs/build-cli": patch
---

Package manager commands now expose a nonempty argument tuple. Shell declarations return concrete command data, so callers can join or spread the arguments before planning. Biome keeps the executable when it expands source globs. The commands themselves are unchanged.
