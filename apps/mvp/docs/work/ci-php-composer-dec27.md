---
title: Keep Composer and coverage settings on each PHP job
status: done
area: ci
owner: taber-codex
updated: 2026-12-27
links:
  - packages/ci/src/inventory/Setup.vibe
  - packages/ci/src/generate/Steps.vibe
  - packages/ci/test/generate/NamedSetup.test.ts
  - packages/ci/test/inventory/SetupPhp.test.ts
---

A four-version PHP workflow could not convert because it asked setup-php
to install Composer and disable coverage. Preserve those two literal inputs
on the original action. Include the options in the environment signature
even when only one job runs. Leave defaults alone when the inputs are
absent and keep rejecting other tools, drivers and expressions.

Check the generated workflow for each matrix leg. Run the conversion
again to verify drift detection. Local replay still depends on a matching
PHP environment. It cannot establish hosted setup costs.
