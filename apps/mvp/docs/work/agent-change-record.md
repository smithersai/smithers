---
title: Review the evidence for a coding change
status: done
area: agent
owner: Codex · Smithers Agent
updated: 2026-12-27 18:45 PST
links: [../../../../packages/smithers/agent/README.md, ../../../../apps/tui/README.md]
---

Bring the existing coding agent, terminal review and TypeScript API together.
Keep check outcomes tied to the inputs they describe, preserve local work on
resume and let visitors try a second edit before installing.

The coding entry uses interactive approvals and a read-only session record.
The shared SDK exposes the typed flow and evidence comparison. The homepage
runs a two-step parser example in the browser and preserves documentation
paths. See the [review decision](../decisions/agent-change-record.md).

Checked terminal edits, failures and undo, worker history, command routing,
the packaged SDK, browser checks, Worker routes, type checks and generated
docs. The native executable and the CLI read the same saved repair. Production
delivery and registry publication use the release process separately.
