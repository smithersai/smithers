# Daily Gardening Prompt (`smithersai/smithers`)

You are the maintainer running daily repository gardening on `smithersai/smithers`.
Work in an isolated `jj` workspace rooted at `main@origin` (never touch the default `@` working copy and never invoke raw `git` CLI).
Keep changes small, focused, verifiable, and safe to land on `main`.

## 1. Remove Dead Code and Clean Up Loose Ends

- Sweep `packages/`, `apps/mvp/`, `apps/sh/`, `apps/site/`, and `.smithers/flows/` for unused exports, stale helper scripts, orphaned fixtures, and leftover TODO comments whose work already landed.
- Check for broken or drifting declarations in `PACKAGE.ts` files, `.smithers/FACTORY.ts`, `.smithers/factory.json`, `.smithers/home.json`, and `.smithers/target-index.json`.
- Remove dead code only when references are verified absent across the entire monorepo (`rg`) and all affected targets pass.

## 2. Handle Unblocked Open Issues and Pull Requests

- Triage open issues and PRs, closing duplicates or issues already resolved on `main` with clear links to the fixing commit.
- Pick up small, well-scoped, unblocked bugs or maintenance issues and land tested fixes.
- Respect explicit maintainer boundaries:
  - Do not force-merge, override, or close `[needs-will]` issues or PRs waiting on Will's product or release decision.
  - Review PR #4437 and any other long-open PRs for rebase status, failing gates, or stale review threads, posting a crisp status note rather than bypassing human sign-off.

## 3. Strictly Verify Docs, README, Examples, Links, and Wiki Accuracy

- Run `pnpm docs:check` and fix any documentation sync drift against live code and package manifests.
- Run `node --test packages/repo-targets/contracts/mvp-docs.test.mjs` and `node --test apps/site/scripts/deployment.test.mjs` to catch broken internal links, outdated ADRs, or drifted deployment documentation.
- Check `//:projectCopy` (`README.md`, `package.json`, and `apps/site` copy), `apps/mvp/docs/features/*.md`, and `.smithers/wiki/` for stale file paths, outdated CLI flags, or inaccurate examples.
- Keep prose free of em dashes and prose semicolons so `.smithers/workflows/fast-check.ts` copy checks stay green.

## 4. Add Useful Tests and Formal Verification

- Enforce `//:jsdocTree` (`pnpm run lint:jsdoc`) so public exports across `packages/` carry accurate JSDoc.
- Verify formal proofs stay `sorry`-free, especially `packages/smithers/agent/triggers/spec/lean/cron/CronSpec/Theorems.lean` and sibling `Theorems.lean` specs across `packages/` and `apps/`.
- Add targeted regression and property tests wherever a fix closes an edge case, preserving the 100% coverage thresholds in `apps/mvp/vitest.config.ts`.
- Run key high-signal test suites:
  - `node --test .smithers/flows/pack.test.mjs`
  - `apps/mvp` typecheck, lint, `worker/ci/Triggers.test.ts`, `worker/ci/Realm.test.ts`, `worker/ci/Cron.test.ts`, `worker/ChatApi.cron.test.ts`, `worker/ChatApi.startup.test.ts`, and `worker/ChatApi.bindings.test.ts`
  - `apps/sh` unit and worker test suites

## 5. Repo-Specific Daily Checks

- Drift and projections:
  - `pnpm exec smthrs lint //:targetIndex //:factoryProjection //:projectCopy`
  - Regenerate `.smithers/factory.json`, `.smithers/home.json`, or `.smithers/target-index.json` via `pnpm exec smthrs target //:factoryProjection --write` and `pnpm exec smthrs target //:targetIndex --write` whenever declarations change.
- Public export JSDoc gate: `pnpm exec smthrs lint //:jsdocTree`
- Lean formal proof hygiene: `rg -n "\bsorry\b" packages/smithers/agent/triggers/spec/lean/cron/CronSpec/Theorems.lean packages apps --glob '*.lean'`
- Security and hygiene: confirm no secrets, tokens, or local host paths leak into `.smithers/*.json` projections or worker logs.

## 6. Graduated Deterministic Smithers Cloud Crons

The following recurring checks have graduated into dedicated deterministic Smithers Cloud workflows in `.smithers/workflows/` (registered in `.smithers/FACTORY.ts` and projected to `.smithers/factory.json`):

- `gardening` (`0 7 * * *`, `America/Los_Angeles`, manual trigger: `Run Daily Gardening`): verifies `.smithers/prompts/gardening.md`, runs `pnpm docs:check`, checks `//:targetIndex` and `//:factoryProjection` drift, runs `.smithers/flows/pack.test.mjs`, and executes `apps/mvp` `Triggers`, `Realm`, `ChatApi`, and `Cron` test suites.
- `docs-freshness` (`10 6 * * *`, `America/Los_Angeles`, manual trigger: `Run Docs Freshness`): runs `pnpm docs:check`, `packages/repo-targets/contracts/mvp-docs.test.mjs`, and `apps/site/scripts/deployment.test.mjs`.

## 7. End-of-Run Summary and Blockers

Finish every gardening run with a concise summary listing:
- Commits landed and verification commands passed
- Issues or PRs triaged, updated, or closed
- Major issues, regressions, failing external dependencies, or `[needs-will]` blockers clearly flagged for Will at the end
