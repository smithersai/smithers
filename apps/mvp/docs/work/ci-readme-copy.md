---
title: Start both CI READMEs with the published inventory command
status: done
area: build
owner: Codex CI documentation
updated: 2027-01-01
links:
  - packages/ci/README.md
  - packages/ci/scripts/npm-readme.md
  - packages/ci/test/docs.test.ts
---

Both first examples used `attach` even though the pinned preview lacks it.
They now match the guide's inventory command. Replay has separate examples,
file generation requires a deliberate next step and the factory walkthrough
is marked unreleased.

The first-block check failed before the edit. Five focused documentation
checks passed in isolation after it. Sixteen misleading first examples
failed on each page and the two controls passed. The release flow staged
the documentation with the current pin and two simulated versions. The
public install script refreshed the CLI and Node versions. Formatting passed.
These checks did not build, install or publish a package.
