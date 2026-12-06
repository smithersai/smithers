---
"@smthrs/platform-node": patch
---

`vibelang-unplugin` is now an optional peer of `@smthrs/platform-node` instead of a dependency, so installing the SDK no longer pulls the VibeLang compiler and `dprint`: a cold `npm install @smthrs/platform-node @smthrs/flows effect` drops from 428 MB and 188 packages to 302 MB and 174. `SandboxedFlow` bundles TypeScript and JavaScript entries without it. A project whose sandboxed entry imports `.vibe` source installs it with `npm install vibelang-unplugin vibelang`; without it the bundle fails with `bundle_failed` and that command. Uses the library catalog's `@smthrs/platform-node` host entry.
