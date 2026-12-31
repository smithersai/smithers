---
title: Resolve Windows file mutations in the guest directory
status: done
area: build
owner: codex-dx
updated: 2026-12-30
links:
  - packages/smithers/flows/sandbox/src/Sandbox/layerHost.ts
  - packages/smithers/flows/sandbox/test/ToolPlacement.integration.test.ts
---

A native Windows path passed through POSIX dirname and basename leaves
a new file's lock at a different address from the existing file's lock.
Exercise the real Windows path service and keep POSIX guests independent.

The regression reproduced a Windows parent of `.` before the change.
Use the supplied Windows path service only for Windows workdirs and
derive resolution relative to that session. A Linux guest still treats
backslashes literally. The seven focused files passed 138 tests, with
three existing host skips, including successful real directory and
Alpine tool placement on macOS. The native Windows job remains open.
