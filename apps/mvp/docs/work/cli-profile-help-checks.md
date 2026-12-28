---
title: Match CLI documentation to the serving profile and actual help
status: done
area: cli
owner: codex-dx
updated: 2026-12-27
links:
  - https://github.com/smithersai/smithers/blob/38b8cd8242aa1d26861014718c0db84c8a2392fd/packages/smithers/docs/guides/wire-the-mcp-server.md
---

The MCP guide describes two different catalogs. Validate ordinary
examples against the unified CLI. Compare the entire Pi tools table
with the commands registered by the Pi server, and require the profile
selector beside it. A local tool in the wrong section must still fail.

The CLI budget assertions check the exact text users see. The two
defaults and both ways to disable a cap remain part of the contract.
