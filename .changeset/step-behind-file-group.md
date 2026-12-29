---
"@smthrs/build-cli": patch
---

Fix a stale pass in observed runs. A step that reaches another step only through a `Filegroup` was answered from its stored record before that other step ran again, so it could report a pass for files that were about to change. The step now waits for every step the group reaches.

A `tsconfig.json` with `moduleSuffixes` now also resolves a directory import to a suffixed index file, for example `dir/index.web.ts`.

A `/// <reference types="@scope/name" />` now finds the types that DefinitelyTyped publishes as `@types/scope__name`.

A plan now narrows a TypeScript dependency to its declarations only where the run would. A step that also reached files under that dependency through `Cargo.Fetch` or `Go.Packages` was planned with rows its run never used, so its cache key changes once.
