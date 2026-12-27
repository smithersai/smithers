---
title: Run the canonical package graph test with its declared inputs
status: done
area: ci
owner: Codex
updated: 2026-12-27
links:
  - packages/smithers/flows/canonical/PACKAGE.ts
  - packages/smithers/flows/canonical/test/Package.test.ts
---

The child process imports the real workspace and build definitions. A missing
input forced a second run outside confinement and prevented result reuse.

Declare the workspace manifests and build sources only for the test suites.
A clean Linux reader restored both results and all 97 output files from an
isolated HTTP cache. A changed test reran while the library stayed cached.
A deliberate regression failed without writing back. The unconfined source
groups stayed local throughout.
