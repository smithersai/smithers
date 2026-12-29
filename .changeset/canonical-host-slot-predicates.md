---
"@smthrs/canonical": minor
"@smthrs/engine-store": patch
---

`adoptTypePredicates(types)` hands a host's `node:util/types` to `@smthrs/canonical`. An ordinary object then costs no caught `TypeError` instead of 13, so `canonicalize` serializes objects it has not seen before about 40 times faster. `@smthrs/engine-store` calls it on Node, Bun and Cloudflare Workers. Without it, and in a browser, each object is probed once. Canonical bytes do not change.
