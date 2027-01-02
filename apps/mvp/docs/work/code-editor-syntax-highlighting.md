---
title: Restore syntax highlighting in the code editor
owner: Codex
area: ui
status: in-progress
updated: 2027-01-01
links: [../../../../packages/smithers/ui/README.md]
---

CodeMirror parsed JavaScript but displayed plain text. The language package and the JavaScript grammar used different copies of `@lezer/highlight`, so the editor did not recognize the grammar’s tags.

Align the language package with the grammar at 1.2.5. In the [editor test](../../../../packages/smithers/ui/tests/code-editor.test.tsx), the comment includes an emoji to check UTF-16 positions. Switching to plain text must clear the decorations. Switching back must restore them without replacing the editor view.

Run `pnpm --filter @smthrs/ui exec bun test --isolate tests/code-editor.test.tsx` after a frozen install. If the lockfile changes, check the language and grammar resolutions together.
