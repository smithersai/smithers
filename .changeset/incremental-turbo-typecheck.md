---
"smithers-ci": patch
---

Use `Predictive.turboTypecheckFilters` to narrow a TypeScript check to changed workspaces and their consumers, including project references and path aliases. For standalone no-emit projects, `Predictive.incrementalTypecheckArgs` lets the compiler reuse state on a persistent worker.
