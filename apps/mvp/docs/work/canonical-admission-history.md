---
title: Check canonical admission work at the first impossible field
status: done
area: flows
owner: Codex
updated: 2026-12-27
---

# Admission budgets and observable array lengths

- deeb377f and b20e3e69. The descriptor suite varies enclosing record widths and checks strict array admission at the remaining member budget and one on either side. Both readers must reject a huge sparse array after inspecting only its length descriptor.
- d4f88b29. The first impossible node, byte or member prefix must stop descriptor collection even on a 2,048-key input. The assertion counts descriptors. Listing the keys can still take time proportional to the record width.
- a7595f0c and 9ccaf638. Both distributed module formats check quoted paths and exact UTF-8 budgets around the long ASCII fast path, including control characters and surrogate pairs.
- b98720a2 and 8bc6f7b6. Both module formats compare observable length coercion with native JSON and require a stable error on bigint.

The four new theorems in CanonicalSpec.Theorems prove inclusive residual member admission, strict array rejection before item descent, and two preflight cutoffs. The differential suite checks 384 concrete decisions against the compiled Lean oracle. Proxy behavior, JS coercion and descriptor counts are runtime checks outside this JSON tree model.

From packages/smithers/flows/canonical run the following commands.

```sh
(cd spec/lean/canonical && lake build)
pnpm exec vitest run test/BoundedJsonDescriptors.test.ts test/Canonical.lean-diff.test.ts --coverage.enabled=false
pnpm run test:dist
```
