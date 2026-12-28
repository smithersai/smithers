---
"@smthrs/crypto": patch
---

`Sha256.digestStream` fails with `Sha256Error` for a chunk it cannot read instead of dying. Name-based UUIDs no longer change bytes the host `Digest` service still owns.
