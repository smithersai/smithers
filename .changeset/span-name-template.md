---
"@smthrs/model": patch
"@smthrs/cli": patch
---

Model requests work with Effect 4.2. A fresh `npx smthrs` install resolves
that release, and every model call stopped with "Worker stopped unexpectedly"
before it reached the provider.
