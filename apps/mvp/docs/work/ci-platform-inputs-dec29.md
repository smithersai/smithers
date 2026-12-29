---
title: Keep platform checks reproducible from their declared inputs
status: done
area: build
owner: codex-dx
updated: 2026-12-29
links:
  - packages/smithers/build/build-cli/PACKAGE.ts
  - packages/repo-targets/test-utils/windows-access.mjs
  - packages/smithers/agent/std/test/SearchWindowsPaths.test.ts
---

The compiler now declares the script types, shared test helpers and
JSON fixtures it reads. The required test-wiring job checks the generated
index against imports and flags module-relative URLs used as file paths.
The regenerated index retains all prior inputs and named dependencies.

Run `pnpm exec smthrs test //packages/repo-targets:testScriptWiring` and
`pnpm exec smthrs lint //:targetIndex` after changing package definitions.
Run the affected compiler checks twice. A successful build can still
report a discarded attempt in the declared tree.

Linux tests cover remote search with both path services, the native
filesystem and simulated Windows failures. The hosted Windows job
remains the authority for actual grants, handles and process exits.

The test compiler checks also cover the package declaration, evaluation
programs and Vitest settings imported by tests. Keep the macro sources
and their workspace inventory on the check, outside the library build.
The workflow preflight in CONTRIBUTING.md passed all 18 workflows and
caught the original bare glob when it was restored in a temporary copy.
