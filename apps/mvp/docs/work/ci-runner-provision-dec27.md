---
title: Provision generated jobs from a trusted runner image
status: done
area: ci
owner: taber-codex
updated: 2026-12-27
links:
  - packages/ci/src/generate/Render.ts
  - packages/ci/test/package/install.test.ts
  - packages/ci/docs/operations/runner-archive.md
---

Let managed Linux x64 runners use a verified release archive in a fresh
tool directory. Keep npm installation for runners without an archive.
Test the generated setup and both launchers, including failures before
any unverified tool runs.

The generated setup verifies the checksum before extraction and checks
all three pinned package versions. The Cloudflare run passed 330 tests
across 15 files. A separate run exercised the generated steps on
biuworks/bilibili-digest, including checksum rejection, drift detection,
a failing test and recovery. Managed images must opt in. Avoiding npm
setup alone did not make the natural change series faster than npm test.
