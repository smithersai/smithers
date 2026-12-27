---
title: Verify CLI diagnostics and live query updates
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/app-core/docs/api.md]
---

Live queries track changes by collection and key. Each GUI subscription owns a separate disposer, and a throwing listener no longer stops updates. The in-memory engine resumes from the latest retained receipt or journal position. Unknown CLI commands report the same refusal with or without payload flags.

Seven regression cases failed before the fix. The focused adapter and core tests use local in-memory fixtures. The API reference documents the corrected behavior and exported names.
