---
title: Include the patterns browser workflow in CI and release lint
status: done
area: build
owner: codex-dx
updated: 2026-12-27
links:
  - https://github.com/smithersai/smithers/commit/896349313d8cf68380579906db11d32e889f2239
---

The tracked-file check reported that the new browser workflow was
missing from all three Actionlint lists. The root declaration now
includes the workflow. Generated CI, the target index and release
validation cover the same 17 workflow files.

When adding a workflow, update the root workflowLint list and the
release job. Regenerate CI and its inputs from the workspace root.

```sh
node --import vibelang/register packages/repo-targets/contracts/generate-ci.mjs
pnpm exec smthrs target '//:targetIndex' --write
node packages/repo-targets/contracts/check-tracked-hygiene.mjs --include-untracked
pnpm exec smthrs lint '//:ci' '//:targetIndex'
```
