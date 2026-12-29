---
title: Give each issue import its own durable run
status: done
area: factory
owner: codex-dx
updated: 2026-12-28
links:
  - .smithers/flows/issues/file-tree/resume.test.mjs
  - .smithers/flows/issues/file-tree/flow.ts
---

The restart tests asked for the newest import in the developer's checkout.
A concurrent run could change that answer. Use a private working directory
with the real flow and validation sources. Invoke the checkout's CLI
directly so the package manager cannot reinstall the shared dependencies
from a temporary project.

Two process tests passed on Linux. One kills the CLI before the attach
and again with the response outstanding. The other races two resumes.
Check for one completed driver and one rejected claim, every attachment,
and no duplicate issue. Show early CLI failures while waiting for a write.
Remove the temporary project and token files after each test.
