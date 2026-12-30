---
title: Exercise affected input selection on clean CI workers
status: done
owner: codex-dx
area: build
updated: 2026-12-30
links:
  - nix/whatsabi/inputs.test.mjs
  - packages/smithers/PACKAGE.ts
  - packages/repo-targets/contracts/test-reach.test.mjs
  - packages/repo-targets/contracts/workflow-jobs.mjs
---

The selector chooses its profile at import time. The fixture must load it
after entering the temporary checkout. The six fingerprint and stale graph
cases now run in `//packages/smithers:affectedWorkspace`. Only the replay
needs a configured WhatsABI checkout.

The coverage audit resolves workflow, job and step working directories
before applying `pnpm --dir`. It also rejects name filters and focused
runs as evidence for an entire file. A filtered invocation can exit
successfully without executing a single test in the named file.

Run `smthrs test //packages/smithers:affectedWorkspace //packages/repo-targets:testScriptWiring`
to check the selector, the workflow rules and the remaining exceptions.
