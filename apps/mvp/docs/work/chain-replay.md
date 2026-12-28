---
title: Preserve spent call slots on chain replay
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/agent/chain/docs/api.md]
---

Resume counts admitted calls across the tree, including failures. A
rejected author result with two journal entries spends one slot. Script
failures and budget refusals spend none. A crash before a successful
handler's receipt still permits another attempt at the same slot.

The runner checks the envelope before writing the first event. A handler
that parks during interruption leaves the slot open without a defect.
Empty author context lines are omitted from the request.

Seven checks failed before the changes. The expanded offline run passed
198 tests across eight suites. Formatting and focused type checks passed.
The full package matrix was outside this pass.
