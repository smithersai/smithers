---
"@smthrs/canonical": patch
---

`nativeBrand` answers from `node:util/types` again on a host that publishes it, as its documentation says. An ordinary object no longer costs 13 caught `TypeError`s, so `canonicalize` serializes objects it has not seen before about 40 times faster. A host without those predicates, a browser included, still probes each object once.
