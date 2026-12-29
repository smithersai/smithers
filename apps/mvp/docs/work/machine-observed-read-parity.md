---
title: Keep machine read checks stable across commits and runner tool paths
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - ../../../../packages/smithers/build/build-cli/test/Machine.test.ts
  - ../../../../packages/ci/test/cli/observedRunner.test.ts
---

A fresh machine owns its Git object directory. New files in the alternate
store must not inflate the directory link count seen by a hook installer.
Verify the predicted directory against a real checkout. Also exercise the
step watchdog with a leading tools directory that has no sleep executable.

The regression compares a new machine, its predicted directory and a
checkout with a new loose object directory. It checks the link count and
the names a hook installer sees. The full checkout must still report the
new directory. The runner case replays five commits with an empty tool
directory prepended to PATH and checks the recorded reuse decisions.
