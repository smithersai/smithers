---
title: Check the bytes of native patch moves and updates
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - ../../../../.smithers/flows/test/coding-filesystem-native.test.ts
  - ../../../../packages/smithers/agent/std/test/ApplyPatch.test.ts
---

The coding fixtures expected a new final newline after editing or moving a
file whose last line was unterminated. Exercise both forms in one batch
and check the persisted bytes before and after a rejected write.

The same seven tests passed on Node and Bun with the native helper. The
Bun launcher now selects files under the hidden flows directory explicitly.
All twelve gate and inventory tests passed after adding eight missing source
groups and separating the local driver checks from the native guest tests.
Only the installed guest can verify the full broker session.
