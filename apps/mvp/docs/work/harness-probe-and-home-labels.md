---
title: Probe each harness binary once and shorten paths under any home
owner: Claude
area: sdk
status: done
updated: 2026-12-27
links: [../../../../packages/smithers/agent/harness-detect/README.md]
---

OpenCode's three rows now share one version probe. Credential labels use `~` when the home directory has a trailing separator or Windows forward slashes. The README states which vendors check their API-key variable first and how `probeEnv` picks path rules. New tests failed on the old source and passed with the fix at 100% coverage in a Cloudflare Sandbox. Narrowing which stored fields count as a sign-in still needs each vendor's file format confirmed.
