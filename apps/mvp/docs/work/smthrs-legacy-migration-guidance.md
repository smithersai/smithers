---
title: Keep migration commands and published smthrs files in sync
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smthrs-deprecation/README.md]
---

The 0.x migration walkthrough uses the same tagged CLI to plan and apply
changes. The replacement guides agree on SQLite and PostgreSQL, and the
published pages link to the site’s API routes or the canonical repository.

All 52 tests passed, including a repeat with the CommonJS declaration
initially absent. The package rebuilt that file. A local tarball consumer
checked the notice under import and require, both declaration paths,
the CommonJS marker and the CLI version.
