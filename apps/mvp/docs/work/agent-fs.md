---
title: Parse command array options and named fields
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/agent/fs/docs/contract.md]
---

Agent commands now accept one array element, repeated flags or a JSON array.
They preserve snake_case names and keep positionals after referenced boolean
flags. Record input from Incur retains its existing schema validation.

Six regression tests failed on the original source. All 91 tests in the
command and schema bridge suites passed after the change. The focused run
covered all lines and branches in both changed source files.
