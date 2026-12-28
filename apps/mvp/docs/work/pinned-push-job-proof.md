---
title: Verify the jobs behind a pinned push
status: done
area: sdk
owner: Codex
updated: 2026-12-27
links: [../../../../.smithers/flows/evidence/state/CLI.md]
---

A successful push for a pinned commit could pass with no reported jobs.
The reader now checks the workflow and head repositories before asking for
the exact attempt's jobs. An empty job page leaves the verdict unknown.

Run the regression tests and the request count benchmark from the repository root.

```sh
cd .smithers/flows/evidence/state
node --test state.test.mjs cli.test.mjs history-*.test.mjs
node state-bench.mjs
```

The pinned benchmark puts a failure in the last job of a 50-job page.
The first read makes two requests. The cached read makes none.
