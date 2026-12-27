---
title: Remember failed optional confinement attempts in script checks
status: done
area: ci
owner: release-evidence-dec26
updated: 2026-12-26
links:
  - PACKAGE.ts
  - packages/smithers/build/targets/src/GithubCiGen.ts
  - packages/smithers/build/targets/test/GithubCiGen.test.ts
  - packages/repo-targets/conformance/ci.test.ts
---

Keep the full deciding runs. Let default-branch script checks remember a
failed optional attempt under the same rules as the Linux workspace shards.

The Linux script job restores its own main-branch attempt history. A matching
failure can suppress only the optional attempt for 24 hours. The deciding
check still runs. The cache stores hashes and times, never command output.
Keep this partition separate from numbered workspace shards.

Verified the regenerated workflow against all 16 script checks, exercised
collection and expiry, and ran the target coverage and repository contract suites.
