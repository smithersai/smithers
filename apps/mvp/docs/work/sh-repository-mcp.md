---
title: Restore repository MCP discovery and consent on the terminal site
status: done
area: mcp
owner: codex-architecture
updated: 2026-12-27
links: []
---

The terminal site returned the SPA for repository MCP and OAuth discovery.
Route these requests through the existing ChatApi service and keep the sandbox
MCP endpoint independent. Require a person to review each new grant.

The local Chromium test covers registration, cancellation, approval, token
exchange and repository initialization through the built site and ChatApi.
The production release must verify both discovery documents and the signed-out
repository response. See the release checks in [the terminal README](../../../sh/README.md).
