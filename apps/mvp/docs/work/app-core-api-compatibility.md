---
title: Check app-core declaration compatibility
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/app-core/CHANGELOG.md]
---

Compared the eight declarations emitted before and after 81a8d8bc. The public exports and TypeScript signatures match. Two comments in Core.d.ts explain when a query resumes and how retained receipts affect the starting journal sequence. Both behaviors are in the package release notes.

The CLI journal options, workbench receipt schemas and package adapter tests type-check against both declaration sets. Updated the reviewed Core.d.ts entry only.
