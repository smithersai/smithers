---
title: Keep inline code layout and appearance in one rule
status: done
area: docs
owner: Codex
updated: 2026-12-27
links: [../../../site/src/styles/starlight.css]
---

The inline code regression failed because two rules split layout from
appearance. Keep one rule for code outside preformatted blocks. Preserve
the theme border and wrapping for narrow columns.

The existing regression failed before consolidation. The docs regression
and branding suites then passed 24 checks with zero failures. The existing
strict declaration check remains a TODO for published dependencies.
