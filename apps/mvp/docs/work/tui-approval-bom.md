---
title: Show byte order mark changes before approving a write
status: done
area: tui
owner: Codex UI review
updated: 2026-12-29
links:
  - ../../../tui/src/approvals.ts
  - ../../../tui/test/approval-view.test.tsx
  - ../../../tui/test/approvals.test.ts
---

Replacing a file with the same text minus its UTF-8 byte order mark showed
`+0 −0`. The approval preview should show the changed first line with a
visible `[BOM]` marker. A targeted edit preserves the file's existing mark.

The terminal regression renders the real preview at 80×24 and checks both
signed rows. Other cases cover adding the mark, writing the same bytes and
editing the first line. The write and approval policies stay unchanged.
