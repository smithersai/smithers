---
title: Keep the repository tree in sync with navigation
status: done
area: ui
owner: Codex
updated: 2026-12-29
links: [../features/repo.md, ../../../../packages/smithers/ui/repo-view/docs/api.md]
---

The repository browser now reveals the active file after navigation from
outside the tree. A line jump or a file update preserves a manual collapse.
Explicit folders appear even before any files under them have loaded.

When a partial list omits the current file, `@smthrs/repo-view` shows the
host's file state and includes a confirmed file in `@smthrs/ui`'s tree while
it is open. Changing location or receiving a complete listing drops that
temporary entry. The host still owns file loading and controlled expansion.

The RepoView and first-visit tests cover navigation, partial results,
missing files, loading, failures and recovery. The keyboard check in
Chromium covered Enter, Space, focus and browser Back.
