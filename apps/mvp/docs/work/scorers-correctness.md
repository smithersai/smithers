---
title: Count quoted diff paths and recognize complete text in scoring checks
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../packages/smithers/agent/scorers/docs/api.md]
---

Diff scorers now count quoted paths with tab-separated timestamps.
Text checks match literal curly quotes in regular expressions, count quoted
questions and close backtick fences only at the matching width or longer.
Both README tables list the public scorers.

Verified 78 focused cases, including the isolated diff parser. Production
and test type checks, formatting and scoped site generation passed.
The focused run omitted leakage checks and full scorer construction.
