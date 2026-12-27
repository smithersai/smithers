---
title: Respect stream event types and JSON payload boundaries in MCP
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/mcp/docs/guides/connect-a-server.md]
---

The HTTP client now dispatches only untyped and explicit message events.
Blank lines reset the event type. The frame limit counts joined UTF-8
data, including a newline between fields. The stream limit still counts
every byte, including comments and ignored heartbeats.

HTTP 503 while answering a server ping fails the current request. A
later request can proceed. Malformed RPC messages and invalid acceptance
responses remain terminal.

Eleven regressions failed before the fixes. All 104 offline tests passed
afterward. The HTTP fixture used in-memory responses, including a stream
delivered one byte at a time.
