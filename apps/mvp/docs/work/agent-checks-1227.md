---
title: Verify the checks a coding agent relies on
status: done
area: ci
owner: Codex agent tooling
updated: 2026-12-27
links:
  - ../../../../.smithers/flows/coding/check-detection.ts
  - ../../../../.smithers/flows/checks/check-cache.mjs
  - ../../../../packages/repo-targets/contracts/check-tracked-hygiene.mjs
---

Blank package scripts no longer mask a real Make target or a later script
alias. The coding host checks both paths in Node and Bun. When a check export
contains incomplete JSON, the cache drops that entry before publication or
restore. A later valid result can still repair an old entry.

The shared ESLint configuration now applies the same three repository rules to
production TypeScript and VibeLang in mixed packages. It catches uninstalled
safety services, discarded causes and implicit environment defaults. The
VibeLang parser runs syntax checks without TypeScript type information.

The tracked-file check compares GitHub workflows with the root actionlint
declaration and both invocations. When adding a workflow, update
`workflowLint` in the root `PACKAGE.ts`, regenerate CI, mirror the arguments in
`.github/workflows/release.yml` and update the workflow inventory test.

Run the focused checks from the repository root after installing dependencies.

```sh
node --test .smithers/flows/test/coding-check-detection.test.ts .smithers/flows/checks/check-cache.test.mjs
bun test ./.smithers/flows/test/coding-check-detection.test.ts
node --test packages/repo-targets/contracts/check-tracked-hygiene.test.mjs packages/repo-targets/contracts/entry-points.test.mjs
```
