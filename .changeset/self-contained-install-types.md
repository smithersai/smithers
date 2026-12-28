---
"@smthrs/targets": patch
---

`Pnpm.Install` and `Bun.Install` no longer pull TypeScript sources into a
consumer's type check. Their declarations named modules outside the published
files.
