---
title: Cover launcher variables and reviewer inspection errors as root
status: done
area: build
owner: codex-dx
updated: 2026-12-27
links:
  - https://github.com/smithersai/smithers/commit/38b8cd8242aa1d26861014718c0db84c8a2392fd
---

The native permission tests need an unprivileged user. In a root Linux
container all 222 test files could pass while the coverage gate failed
on the environment filter and reviewer module inspection.

The launcher test records arguments from a child process and asserts that
an empty variable is present and an unset variable is absent. A second
test presents a looping symlink to the Windows module inspection path
on POSIX. It checks for a review error before process creation. The
existing unprivileged permission tests remain separate.

From `packages/smithers/build/targets`, run `pnpm exec vibelang -p
tsconfig.test.json --noEmit` and `pnpm exec vitest run`. Only a complete
run exercises the four package-wide coverage gates.
