---
"@smthrs/kernel": patch
---

The guarded HTTP client honors `redirect: "error"`: it fails on a redirect response instead of following it. More unreachable-host messages from git and curl are recognized.
