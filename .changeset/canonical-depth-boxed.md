---
"@smthrs/canonical": patch
---

Bounded JSON reads no keys of an object past the depth limit and its path cost is constant per level. `sortCollections` keeps boxed primitives, and native errors are recognized on hosts without `Error.isError`.
