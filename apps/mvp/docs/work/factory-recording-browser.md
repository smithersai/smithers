---
title: Provision Chromium for the coding factory recording test
status: done
area: build
owner: codex-dx
updated: 2026-12-28
links:
  - packages/repo-targets/ci/toolchain-catalog.ts
  - packages/repo-targets/test/CiToolchains.test.ts
  - .smithers/flows/test/recording.test.ts
---

The recording test launches Playwright and verifies frames and video on
a local page. The browser cache belongs to an individual runner. Having
Chromium in the repository job cannot supply it to the factory job.

Declare Chromium on the recording target. Regenerate the workflow and
target index and verify the factory job installs it before the suite.
Keep WebKit restricted to jobs that use it.
