---
title: Release unread file and proxy response bodies
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/effect-code-storage/docs/guides/stream-file.md]
---

A file download can be released before reading. A proxy host can supply
a scope to clean up an unstarted response. Once a consumer starts reading,
the stream owns cleanup and records the transfer outcome exactly once.

Scoped lookup failures retain their remote error labels while the guest
still receives HTTP 502. The offline run passed 26 cases using in-memory
responses and bounded readers. The signed client and live providers were
outside this pass.
