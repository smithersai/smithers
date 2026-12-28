---
title: Copy Flows links during the Share click
status: done
area: flows
owner: Codex
updated: 2026-12-27
links:
  - ../features/patterns-studio.md
  - ../../../patterns-site/Flows-guide.md
---

Share now starts a clipboard write while the click is active. It uses the
same helper as the connection prompt and supplies the link when compression
finishes. If access is refused, the editor waits for the complete URL and
selects it for manual copying.

The timing check failed on the previous editor. Six Chromium checks passed.
The three new checks also passed in WebKit with the clipboard replaced by a
test double. They exercise the native ClipboardItem, the plain-text fallback
and immediate denial.
