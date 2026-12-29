---
title: Run the Patterns Studio browser regressions on site changes
status: done
area: flows
owner: Codex
updated: 2026-12-28
links:
  - ../../../../.github/workflows/patterns-browser.yml
  - ../../../patterns-site/menu-guide-browser.test.mjs
---

Run every Patterns site and
evaluation test on changes to the site or its setup. Each shard gets its
own checkout and runs files serially because the menu suite writes a
shared site bundle. The workflow also supports manual runs and keeps the
separate Factory journey. Catalog links can be checked without Chromium.

The three Linux runs passed all 771 cases with Chromium and the workspace
toolchain. Run all shards locally with the same command the workflow uses.

```sh
for shard in 1 2 3
do
  node --test --test-concurrency=1 --test-shard="$shard/3" apps/patterns-site/*.test.mjs apps/patterns-site/evals/*.test.mjs || exit 1
done
```
