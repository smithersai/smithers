---
title: Open Markdown line links in Code and reveal the same position in a new file
status: done
area: app
owner: portfolio-quality-b855
updated: 2026-12-30
links:
  - packages/smithers/ui/repo-view/src/RepoView.tsx
  - packages/smithers/ui/repo-view/src/CodeFileView.tsx
  - packages/smithers/ui/repo-view/docs/api.md
---

A Markdown line range needs source lines to highlight. The repository browser opens Code for a new line link and remembers an explicit switch back to Preview for that location. An unanchored file keeps the reader's usual mode. A host that controls the mode still decides what to show.

Changing files now reveals a requested line or cursor even when its coordinates match the previous file. Run `pnpm --filter @smthrs/repo-view test` to check Markdown mode changes and file navigation.
