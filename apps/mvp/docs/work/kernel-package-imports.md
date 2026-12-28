---
title: Check the kernel import guide against its exports
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/flows/kernel/README.md]
---

The import guide now marks Capability and Permission as root-only exports and lists the matching test dependencies. The API page and text reference reflect the same guidance.

Three checks failed on the original documentation. All 16 entry point tests passed after the edits in an isolated Cloudflare Sandbox. The focused TypeScript check, dprint and the scoped API generator comparison passed.
