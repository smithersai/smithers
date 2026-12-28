---
title: Install the CI preview in the selected temporary directory
status: done
area: ci
owner: Codex
updated: 2026-12-27
links:
  - ../../../../packages/ci/scripts/site/onboarding-prompt.md
  - ../../../../apps/site/scripts/public-install.test.mjs
---

The onboarding prompt now uses the chosen temporary directory and defaults
to `/tmp`. It checks the physical path before installation so tools stay
outside the home directory that replay masks.

The previous setup ignored the selected directory. The offline installation
fixture passed with `/var/tmp`, a path with spaces and both default cases.
Setup rejected the home directory, a child and a symlink into it before npm.
All six public installation tests and 18 focused documentation tests passed.
Chromium verified both copies of the prompt in the checked-in homepage.
