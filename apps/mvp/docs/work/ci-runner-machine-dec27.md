---
title: Restore a single file on a job machine
status: done
area: ci
owner: taber-codex
updated: 2026-12-27
links:
  - packages/smithers/build/build-cli/src/internal/PackageRunner.ts
  - packages/smithers/build/build-cli/test/MachineExecution.test.ts
---

A step often leaves one event file and removes its own scratch files.
When the scratch files are already absent and the workspace archive is
empty, check the machine archive against the one expected home or
temporary path. If the listing matches byte for byte, extract under the
same supervisor. Keep the usual listing and extraction checks when the
hint differs or the comparison tool is unavailable.

Cloudflare tests covered both recorders, including a changed input that
forced the consuming step to read the restored file and a wrong hint
that required the usual two calls. The observed job and read suites
also passed.
