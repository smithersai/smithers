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

- [Comments](https://github.com/smithersai/smithers-comments/commit/842525f4a28a265c19008aca013b6fc7aa807975) passed 43 tests and fresh ESM, CommonJS and command-line tarball installs. The standalone repository owns the source.
- [Code Storage](https://github.com/smithersai/effect-code-storage/commit/9e7811d6a293478f1ed480aeaba322d4690ce579) and [both local-first adapters](https://github.com/smithersai/effect-local-first/commit/ceaa7f07ae524c9547420be5d16e2b1ed4daa77f) built and passed their package and tarball tests. The [consumer cutover](https://github.com/smithersai/smithers/commit/a052fb5757241b3b434465524461da861c166a8b) passed a full frozen install using the Linux CI tarballs, browser checks and telemetry tests. Land it after fresh registry installs match the locks.
- [LemmaScript compatibility branch](https://github.com/smithersai/lemmascript/tree/smithers/v0.6.6) carries the patched compiler and regression fixtures on the upstream v0.6.6 base. New clones of the fork select this branch by default.
- [Effect fuzz proposal](https://github.com/Effect-TS/effect/pull/11146) is ready for maintainer review. The seven focused suites and upstream automated checks passed, including the long corpus-tail regression. Switch the SDK when a compatible Effect release includes these APIs.
- [GUI client proposal](https://github.com/smithersai/gui/pull/45) carries the terminal, debugger and workbench clients and their UI packages. The [host cutover](https://github.com/smithersai/smithers/commit/bb0148f68624e377314e22c528771e6f8006d8d3) serves versioned GUI assets through the real terminal, debugger, and workbench Worker in workerd. Release metadata verifies the browser’s sandbox command limit matches the host. Removing source from the server checkout requires a verified client build and integration against the hosted service.
- [CI and Build](https://github.com/smithersai/smithers-ci/pull/7) combines the CLI contracts, Build tooling and Bazel site. The destination retains its maintainer review and release process.
- [Prototype snapshot](https://github.com/smithersai/smithers/tree/b27d6b95153a375ee7000625cc4253de0b2c7018/apps/vibelang) and [desktop wrapper](https://github.com/smithersai/smithers/tree/b27d6b95153a375ee7000625cc4253de0b2c7018/apps/vibelang-desktop) are recoverable together on the archive/vibelang-factory-2026-11-30 branch, including the original lockfile and tooling. The desktop app has no live callers and its workspace entry has been removed. The deployed wiki reads and writes apps/vibelang/wiki on Smithers main.

Will chose the published rc.23 command meanings for smithers-ci inventory and replay. The standalone variants move under smithers-ci cloud.


## First npm publications

Use the verified Linux release archives. The first three adapter versions are
0.1.0. Publishing and trusted-publisher setup require an authenticated npm
maintainer. The Comments prerelease should use a prerelease dist-tag.

| Package | Verification run | SHA-256 of publishable archive |
| --- | --- | --- |
| smithers-comments@1.0.0-rc.18 | [Comments](https://github.com/smithersai/smithers-comments/actions/runs/46383465007) | `603606f99aa9b2709d80254d4d830781785528cdb813cb181749ce786298c0c9` |
| @smthrs/effect-code-storage | [Code Storage](https://github.com/smithersai/effect-code-storage/actions/runs/46379561734) | `14441c447880a4c31f3a1c1ecee09705d09efeef26bf8104d9400250388613c2` |
| @smthrs/effect-tanstack-db | [Local-first](https://github.com/smithersai/effect-local-first/actions/runs/46379583158) | `b9d2db86597dba7e6ca627d9966697895d168a42d94e563836a166e9be777ee6` |
| @smthrs/effect-electric | [Local-first](https://github.com/smithersai/effect-local-first/actions/runs/46379583158) | `9db520636d487df4308b47abd785f8dba0edf2b6286aa9ed756aeeb7344b1edb` |
