---
title: Historical input discovery, timeouts and command execution
status: done
area: build
owner: Codex
updated: 2026-12-28
links:
  - packages/smithers/build/targets/test/historical/README.md
---

Check ignore precedence, directory walk costs and timeout propagation against historical and current behavior.

Check the ESLint source and config paths in nested workspaces. Exercise the interpreter selected for Bash and POSIX scripts.

Measure digest read buffers, repeated file lookups, directory resolution and retry behavior.

Verify directory yield boundaries and the extra files a Bun suite declares.

Check the keys and suggestions shown for invalid target declarations.
