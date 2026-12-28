---
title: Run paired native host checks for sandbox package changes
status: done
area: ci
owner: Codex
updated: 2026-12-27
links:
  - ../../../../.github/workflows/native-windows.yml
  - ../../../../packages/repo-targets/contracts/native-windows.test.mjs
---

The Node host depends on the sandbox package. Its Git workspace tests import
NamedWorkspace from that package. Changes confined to the sandbox now
trigger the native Windows and macOS jobs on pushes to main and on pull
requests. The separate portable package suites still require manual opt-in.

The two new workflow checks failed on the previous path filters. All nine
native workflow contract tests passed after updating both filters.
