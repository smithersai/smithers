---
title: Navigate to the selected line in Markdown files
owner: Codex
area: ui
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/ui/repo-view/README.md]
---

Calculate fallback caret positions from the normalized textarea value while retaining the original Markdown. Cloudflare reproduced both regressions. All 58 editor tests passed with the locked ProseMirror versions. Chromium confirmed CRLF, lone CR and mixed line navigation. TypeScript, declaration comparison and whitespace checks passed.
