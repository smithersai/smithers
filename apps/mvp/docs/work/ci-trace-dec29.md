---
title: Make observed move fixtures independent of an enclosing Git index
status: done
owner: codex-dx
area: build
updated: 2026-12-29
links:
  - packages/smithers/build/build-cli/test/ObservedReads.test.ts
---

A trace on the checkout drive can inherit the enclosing Git index.
State explicitly when the fixture has no source index. Also supply
a known empty index and require the two new names, `.tmp1` and
`cache`, while keeping the same read and write assertions.
