---
title: Check the effect of justifying read-only work
owner: Codex
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/agent/regression/README.md]
---

Check the read-only streak in each scripted prompt so an old demand cannot pass for a new one. Require the cap failure code in both scenarios. Cloudflare reproduced the two failing controls and passed six focused tests, scoped type checking and dprint on the new files. The fixture replayed scenario logic without running a model or the full harness.
