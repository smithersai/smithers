---
title: Verify a competing resume against the live owner
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - .smithers/flows/issues/file-tree/resume.test.mjs
  - packages/smithers/control/src/ControlLive.ts
---

The driver can resume from a parked state before the competing CLI
exits. Hold the issue write and read the owner and resume journal in
the isolated control database before and after the competing request.
Both reads must identify the original driver.

If the journal is unchanged, require ClaimLost for the contested run.
A handoff requires exactly one new resume event naming the original
host and process. The receipt must name the same host and process
and report that the driver parked on an event.

Only the original driver may complete the run. Check every submitted
write, all five issue keys and all four attachments. Reject crossed
receipts, a second completion and a handoff to another process.
