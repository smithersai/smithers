---
title: Verify interrupted writes with the installed CLI
status: done
area: release
owner: Codex recovery coordinator
updated: 2026-12-28
links:
  - .smithers/flows/release/fixtures/installed-consumer/release-recovery.mjs
  - packages/smithers/docs/guides/script-the-cli.md
---
The release fixture counts attempts and writes separately. In a fresh Linux
consumer against source b947fee4, a crash before the third write recovered
under the original digest despite a helper edit. Cancellation blocked all
three retry choices. A crash after an irreversible write blocked repeated
resume and retry from a completed sibling. Each case left one write per
action. The release smoke runner uses the installed CLI environment for
this check, including its selection of the packaged native helper.

The published 1.0.0-rc.29 preview still needs destination-side protection
for an unsettled replayable write. Its plan renderer also fails the full
fixture. The CLI guides describe the version boundary.

A separate installed rc.29 check lost an irreversible write receipt. Both
resume attempts exited 1 with no additional attempts. Retry from First then completed
a new run, increasing the attempt count from three to six. An unprotected
append doubled while the destination enforcing one order key kept one copy.
