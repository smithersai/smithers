---
title: Resolve migration imports and distinguish top-level payload fields
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/migrate/docs/api.md]
---

The inventory follows factory aliases, wrappers, local export lists and
directory indexes. It ignores foreign factories and reads only the
top-level schema field a prompt uses. An unknown override leaves the
field unresolved.

The checks recognize comment endings, match complete seat IDs in
decisions and flag unconditional loops in flows. The compiler now
includes the declaration for `String.toWellFormed`, which the parser
uses to replace unpaired surrogates.

Of 62 offline tests, 32 failed before the fixes. All 62 passed after
the changes, including the existing native compiler tests. The focused
type check and formatter passed. No migration ran against a real project.
