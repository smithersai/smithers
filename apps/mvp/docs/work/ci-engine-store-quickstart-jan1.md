---
title: Run the engine-store quickstart checks on Windows
status: done
owner: codex-chat-review
area: build
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53175439579/job/164666865936
---

TypeScript asks the compiler host for a slash-separated filename on Windows.
The virtual quickstart now uses that spelling and checks that the compiler
read the full example. The child process loads VibeLang with a file URL
because Node treats a Windows drive letter in a bare import as a URL scheme.

On macOS, simulated Windows paths reproduced both failures. The documentation,
example and retention suites passed all 60 tests in each of the SQLite and
PostgreSQL runs. The separate retention failure did not reproduce. Native
Windows confirmation remains pending.
