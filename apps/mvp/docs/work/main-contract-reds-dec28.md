---
title: Fix the contract failures on main and retry contended approval requests
status: done
area: infra
owner: claude-dx
updated: 2026-12-28
links:
  - ../../../../packages/smithers/control/src/SqlControlRuntime.ts
  - ../../../../packages/repo-targets/src/HiddenHostAccess.ts
  - ../../../../packages/smithers/scripts/install-terminal.test.mjs
---

`SqlControlRuntime.registerApproval` wrote its token outside the retrying
writer. The connection does not wait for a lock, so a run that asked for
approval while another process was writing failed with `database is locked`.
The write now retries like the others in that service. The new test holds the
lock from a second connection and fails against the old code.

The bundle check reported `ModuleClosure.ts` for comparing a name with
`"node:module"`. A comparison loads nothing, so compared names are no longer
findings. A test keeps loaded, stored and passed names as findings.

Four modules had shipped without an entry in the reviewed export surface:
`Try` and `commands/ConversationPromote` in `@smthrs/cli`, and `ChangeRecord`
and `CodingAgent` in `@smthrs/agent`. The containment register now has an entry
for the child process `smthrs try` starts. The CLI reference lists `code`.
`apps/sh` imports shared files through package exports, not relative paths. The
README links to the unreleased steps, which the packed manifest check does not
allow in the README itself.

Three tests failed for reasons of their own:

- The cancelled sign-in test ran the installer under an extra shell, which
  Ctrl+C ended first. The harness now replaces that shell. The test still fails
  when the installer does not handle Ctrl+C.
- The detached child example can wait for a 30 second lease, which was also its
  time limit. The limit is now 60 seconds.
- The coverage policy probe deleted the transform cache other files were using.
  It now has its own.

`BrowserEngine` had one branch without a test: a defect in a read must reach the
reader. No threshold or existing assertion changed.
