---
title: Turn repeated instructions into flows and skills
status: done
area: terminal
owner: claude-1 le-skill-mining
updated: 2026-12-28
links: [../features/terminal-flows.md, ../decisions/terminal-flow-drafts.md]
---

`smthrs flow draft` reads the prompt history of Claude Code and Codex and lists
the instructions found in at least three conversations on two days. A drafted
flow no longer needs a changing text. `smthrs flow skill` checks a flow and
exports it for Claude Code or Codex.

The Flows canvas already had `create_workflow`, `validate_workflow` and
`export_skill` over MCP. These are the same three steps in the core command
line, for work a person already repeats.
