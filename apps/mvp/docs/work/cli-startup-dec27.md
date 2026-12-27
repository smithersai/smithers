---
title: Reduce startup work for local change and bookmark commands
area: cli
owner: Codex
status: done
updated: 2026-12-27
links:
  - packages/smithers/src/cli/Entry.ts
  - packages/smithers/test/BackendLocal.test.ts
---

A Linux checkout test hit its two-minute limit while invoking eleven CLI processes.
Keep the real jj checkout, process boundaries, timeouts and assertions. Measure
startup work and preserve the full command registry for discovery and transports.

## Change

The entry point recognizes ordinary local change and bookmark invocations.
It mounts the existing backend commands with the normal option parsing and
presentation hooks. Help, schema requests, verbose output, unknown switches
and protocol transports still use the complete registry.

## Verification

The real checkout test now observes the modules loaded by each successful
command. It checks for the local backend and rejects a full registry load.
It still checks ambiguous revisions, working copy changes and conflicts.

In one macOS comparison with the original tests and separate empty caches, the
two checkout tests took 58.5 seconds before and 24.9 seconds after. A separate
trace of `change status --json` counted 2,752 module loads before and 1,138
after. Status, bookmark listing and ambiguous revision output and exit codes
matched the full registry in the same checkout. These are local observations.
Use the Linux workflow for the release timing decision.
