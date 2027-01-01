---
title: Verify Windows Bun process supervision and file replacement
status: blocked
owner: codex-bun-process
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53175439579/job/164666865907
---

## File replacement

Windows rejects a sync on a read-only file handle before either directory
sync runs. The raw Windows refusal tests stay in place. A portable fault
test now uses writable handles for real file syncs and a real rename.
It checks that a directory sync failure after rename leaves the replacement
intact and that replay retries both syncs without a second rename.

On macOS, the four portable cases covered every statement, branch, function
and line in `BunFileReplacement.vibe`. The replacement suite passed eight
cases each under Node 26.5.0 and Bun 1.4.1. The two raw Windows cases still
require the Windows runner.

## Process supervision

The three Windows Bun failures remain open. On macOS, launching the actual
supervisor program against `Control("tls")` reproduced `outcome_missing`
under Bun 1.4.1. The server reported `NO_CERTIFICATE_SET` before readiness.
Node 26.5.0 completed the same authenticated handshake. Windows uses this
channel before it can attach the native job and activate the target.
Keep the existing authentication and job checks until a compatible runtime
or a reviewed transport change passes native Windows tests.
