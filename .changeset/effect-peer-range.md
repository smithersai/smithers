---
"@smthrs/flows": patch
"@smthrs/platform-node": patch
"@smthrs/cli": patch
"@smthrs/database": patch
---

Every published package now declares its `effect` peer as `^4.1.1` instead of exactly `4.1.1`, and optional `@effect/*` adapter peers state no version (#4238). A bare `npm install @smthrs/flows @smthrs/platform-node effect` no longer fails with `ERESOLVE`. An application on `effect@4.2.0` is still refused, now by one remaining cause: the VibeLang `0.0.13` packages these libraries depend on (`vibelang-runtime`, `vibelang`) require `effect@4.1.1` exactly, as a peer and in a runtime guard. The release consumer gate installs and runs the candidate on the Effect npm tags latest and fails until that dependency moves.
