---
title: Preserve unknown lifetime spend and small tool result limits
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/rpc/docs/agent-context.md]
---

The shared `@smthrs/rpc` contract now distinguishes unknown lifetime spend
from an explicit zero. Tool results count the truncation marker against
the byte limit and keep the original counts even at zero bytes. Branch
activity already accepts both scoped package paths and carets.

Six regressions failed on the previous implementation. All 141 focused
tests passed twice with full coverage of the three examined modules.
The root import also passed 7,212 combinations of text and limits.
