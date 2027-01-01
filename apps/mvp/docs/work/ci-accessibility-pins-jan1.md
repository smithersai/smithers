---
title: Document when the CI site accessibility tests need Chromium
status: done
area: build
owner: codex-chat-review
updated: 2027-01-01
links:
  - https://github.com/smithersai/smithers/actions/runs/53192228711/job/164724737916
  - packages/ci/test/stage7/Access.test.ts
  - packages/repo-targets/contracts/test-pins.md
---

The register lists the eight checks that depend on a local Chromium
executable. Their names and conditions are unchanged. The accessibility
evaluation passed all 21 cases with a local site build and a temporary
Chrome Canary profile. After the app-core journal fix landed, all 17
registry checks passed.
