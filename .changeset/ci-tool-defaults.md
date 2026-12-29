---
"smithers-ci": patch
---

When one job pins a tool version and another leaves it to the same setup action, the generated workflow now
preserves both choices. For example, a Flutter format check can follow the stable channel while the build uses a
specific release.
