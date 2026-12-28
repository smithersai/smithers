---
title: Keep Factory input discovery consistent with JavaScript and TypeScript syntax
status: done
area: build
owner: Codex
updated: 2026-12-27
links:
  - .smithers/flows/factory/recipe.ts
---

Resolve literal imports, re-exports and asset paths against the pinned tree. Exercise compact imports, comments, shadowed names and cycles. Reproduce the tracked declarations and reject an undeclared helper.
