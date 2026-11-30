---
title: Extract tools and clients into their owning repositories
status: in-progress
area: workspace
owner: Codex
updated: 2026-11-30
links: [../../../../docs/libraries.md, ../../../../LAND.md]
---

Track the Comments CLI, CI and Build, LemmaScript, the local-first adapters,
Code Storage, the Effect fuzz contribution, GUI clients and UI components,
and the VibeLang prototype archive. Keep the application’s existing contracts
and deployments working through each independently verified consumer switch.

The source baseline is b27d6b95153a375ee7000625cc4253de0b2c7018.

## Verified destinations

- [Comments](https://github.com/smithersai/smithers-comments/commit/94e0656f93d3932c0db71aa4dd26c1c5d54b85dc) passed 43 tests and fresh ESM, CommonJS and command-line tarball installs. The standalone repository owns the source.
- [Code Storage](https://github.com/smithersai/effect-code-storage/commit/9e7811d6a293478f1ed480aeaba322d4690ce579) and [both local-first adapters](https://github.com/smithersai/effect-local-first/commit/ceaa7f07ae524c9547420be5d16e2b1ed4daa77f) built and passed their package and tarball tests. Existing app consumers still resolve workspace packages until the new release is verified.
- [LemmaScript compatibility branch](https://github.com/smithersai/lemmascript/tree/smithers/v0.6.6) carries the patched compiler and regression fixtures on the upstream v0.6.6 base. New clones of the fork select this branch by default.
- [Effect fuzz proposal](https://github.com/Effect-TS/effect/pull/11146) is ready for maintainer review. The seven focused suites and upstream automated checks passed, including the long corpus-tail regression. Switch the SDK when a compatible Effect release includes these APIs.
- [GUI client proposal](https://github.com/smithersai/gui/pull/45) carries the terminal and debugger clients. Removing source from the server checkout requires a verified client build and integration against the hosted service.
- [Prototype snapshot](https://github.com/smithersai/smithers/tree/b27d6b95153a375ee7000625cc4253de0b2c7018/apps/vibelang) and [desktop wrapper](https://github.com/smithersai/smithers/tree/b27d6b95153a375ee7000625cc4253de0b2c7018/apps/vibelang-desktop) are recoverable together on the archive/vibelang-factory-2026-11-30 branch, including the original lockfile and tooling. The desktop app has no live callers and its workspace entry has been removed. The deployed wiki reads and writes apps/vibelang/wiki on Smithers main.

Will chose the published rc.23 command meanings for smithers-ci inventory and replay. The standalone variants move under smithers-ci cloud.
