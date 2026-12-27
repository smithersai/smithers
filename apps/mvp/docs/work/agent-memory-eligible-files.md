---
title: Count eligible files in agent memory selection
status: done
area: agent
owner: Codex agent memory selection
updated: 2026-12-27
links: [../../../../packages/smithers/agent/docs/guides/memory.md]
---

Check the directory limit with seed files, instructions and binary assets ahead of source files.

An explicit seed, two instruction files and 61 binary assets could fill the 64 slots without asking about any source. Filter these entries before applying the directory limit. Keep the seed, ask about the first 64 eligible files in name order and record the 65th as unread.

The boundary test reproduced zero candidates on the parent. The fixed selector passed 144 tests across the memory, reader, calibration and confirmed-bug suites in a Cloudflare Sandbox. Tests used a temporary jj repository and the suite's scripted relevance decisions to inspect exactly which paths reached the judge.
