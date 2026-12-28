---
title: Make generator recovery tests independent of the invoking umask
status: done
area: build
owner: codex-dx
updated: 2026-12-27
links:
  - https://github.com/smithersai/smithers/tree/0293a60c018fe3c6a24fb12fecbe90e29f10dbc9/packages/smithers/build/targets
---

With umask 077, creation could silently produce the exact mode the
generator was supposed to change. Set fixture modes after creation so
the permission drift and recovery race are genuine. Exercise the native
filesystem separately from a host that honors requested directory modes
at creation but rejects a later directory chmod.

All 33 tests in the three affected files passed with umask 077. The
target type check and formatting passed. The wider run also included
an unrelated DocsParity execution test that timed out at 30 seconds.
