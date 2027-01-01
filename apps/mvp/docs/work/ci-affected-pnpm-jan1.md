---
title: Declare the package manager used by the affected dependency fixture
status: done
area: build
owner: codex-bun-process
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53175439579/job/164666865929
  - packages/smithers/build/build-cli/test/AffectedFired.test.ts
---

The nested Vitest suite could see the checkout's pnpm shim on macOS, but the program it launched was outside the
disposable workspace. The exclusive dependency fixture now declares pnpm in the workspace and names it as a tool
of that suite. The other fixtures declare no host binaries. Sandbox policy, selection and assertions are unchanged.

The hosted failure reproduced on macOS with pnpm 11.25.0. All 27 cases then passed, including the named root's
successful, failed and skipped dependencies and the wildcard refusal. The single file did not meet the package-wide
coverage thresholds. The host lookup also resolved the Windows command name using PATHEXT on macOS. Native
Windows execution remains unverified.
