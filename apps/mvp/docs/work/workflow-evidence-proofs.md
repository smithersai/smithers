---
title: Verify final workflow decisions across attempts
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../.smithers/flows/evidence/state/Sources.ts]
---

Check the jobs behind a successful dispatch, queue time and early failures.

The focused unit tests fail against the predecessor of each change.
A successful dispatch used to skip its job page (f2074c14b3). A required
failure could still appear pending (0d245f0237). An interrupted job lost
its observed queue delay (15cff68f2a), and the answer omitted the distinction
between cancellation and an assigned runner (7b12363cc0).

The MCP case reads saved response pages in a child process. The generator
checks 512 more workflow observations. The benchmark checks the read count on both cold and
cached calls, including a failed final job on a full page.

Run `pnpm --dir .smithers/flows run verify:lean` for the seven new theorems
and 94 comparisons with the real adapter. The model starts with structured jobs
and validated timestamps. It covers the four decision rules with the conditions
listed in Workflow.lean. It does not prove transport or parsing.
