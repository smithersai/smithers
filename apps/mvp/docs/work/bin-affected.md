---
title: Keep affected checks aligned with workspace inputs
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/bin/affected/workspace.mjs]
---

Affected checks honor the configured worker timeout in either profile.
Watch mode reports a persistent fingerprint error once and checks again
on recovery, even when the files match the previous successful poll.

The selector follows unindented workspace lists, Vitest mock imports and
references to changed or deleted documentation. Unsupported workspace
lists run all tests. Effect uses file selection for changes that include
documentation because the declaration graph skips those inputs.

Run `node --test` from `packages/smithers/bin/affected` for the seven
offline regression cases. All passed along with eleven existing selector
tests. Worker startup and live watch operation remain outside this check.
