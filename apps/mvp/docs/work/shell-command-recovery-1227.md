---
title: Help an agent recover from shell errors with context already available
area: agent
owner: codex-research-tools
status: done
updated: 2026-12-27
links:
  - packages/smithers/agent/std/src/ShellCommand.ts
  - packages/smithers/agent/std/test/ShellRecovery.integration.test.ts
---

Use only existing command results and the caller's directory selection to
suggest one check on failure. Keep successful output and timeouts unchanged.
Four regression tests failed before the change. All five real subprocess
cases and six output formatting tests passed on Cloudflare, as did strict
type checking and formatting of the changed TypeScript.
