---
title: Keep browser storage refusal evidence on worker restart
status: done
area: build
owner: codex-dx
updated: 2027-01-01
links:
  - packages/smithers/flows/platform-browser/test/browser/Agent.test.ts
  - packages/smithers/flows/platform-browser/src/internal/StorageDiagnostics.ts
---

Exercise a genuine Chromium OPFS refusal in the browser agent harness. Preserve original failure and replay requirements, and expose only bounded diagnostics.

In the browser agent harness a file occupying the OPFS directory reproduced
the empty error in Playwright. The same run now reports the engine reason,
SQLite stage and native error category. Raw messages and annotations stay
in the worker. The regression requires a refusal before any model call.

All three agent cases passed in real Chromium on macOS, including the forced
restart. The 524 Node tests passed with 100% coverage in all four categories,
and typechecking and source lint passed. The original Windows restart still
needs a hosted result before we know which boundary refused it.
