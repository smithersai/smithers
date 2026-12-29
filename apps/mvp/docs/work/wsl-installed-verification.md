---
title: Check the installed WSL version on hosted Windows
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - .github/workflows/windows-confinement.yml
  - .github/scripts/windows-confinement.test.mjs
---

The hosted Windows 2025 image already lists WSL 3.0.5.0. Running the
same installer returned 1603. Verify the pinned download, then use the
installed runtime only when a successful version query returns exactly
one WSL version matching the pin. Check the version again after any
installation. A failed installation still stops the job.

Run `node --test .github/scripts/windows-confinement.test.mjs` with
PowerShell on the path. The job must still install Ubuntu, launch it and
check its kernel before running any confinement tests.
