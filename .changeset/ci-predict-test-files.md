---
"smithers-ci": minor
---

Preview, run and audit predicted Bun or Jest test files with `smithers-ci predict bun` and `smithers-ci predict jest`. Both
commands accept a score cutoff and an optional fitted model. They report predicted skips separately from cache results.
The TypeScript API exposes `Predictive.selectFileTests` for in-process use.
