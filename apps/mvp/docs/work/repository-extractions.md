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

The source baseline is b27d6b95153a375ee7000625cc4253de0b2c7018. The coordinated consumer rehearsal uses 0d3b284f1a246ff439e7d52288211dcd9140ead8, including repository admission, default-branch landing and the standalone LemmaScript fork.

## Verified destinations

- [Comments](https://github.com/smithersai/smithers-comments/commit/842525f4a28a265c19008aca013b6fc7aa807975) passed 43 tests and fresh ESM, CommonJS and command-line tarball installs. The standalone repository owns the source.
- [Code Storage](https://github.com/smithersai/effect-code-storage/commit/9e7811d6a293478f1ed480aeaba322d4690ce579) and [both local-first adapters](https://github.com/smithersai/effect-local-first/commit/ceaa7f07ae524c9547420be5d16e2b1ed4daa77f) built and passed their package and tarball tests. The [consumer cutover](https://github.com/smithersai/smithers/commit/a052fb5757241b3b434465524461da861c166a8b) passed a full frozen install using the Linux CI tarballs, browser checks and telemetry tests. Land it after fresh registry installs match the locks.
- [LemmaScript compatibility branch](https://github.com/smithersai/lemmascript/tree/smithers/v0.6.6) carries the patched compiler and regression fixtures on the upstream v0.6.6 base. New clones of the fork select this branch by default. Its [standalone verification](https://github.com/smithersai/lemmascript/actions/runs/46384645191) passed; the independent Linux campaign passed all 457 unit tests and the full Dafny fixture suite. The proof harness installs the immutable fork archive with a checked SHA-256 and the fork’s own npm lockfile. All 65 consumer harness tests passed on Linux after removal of the vendored compiler. The install and real positive/negative Dafny checks also passed on macOS.
- [Effect fuzz proposal](https://github.com/Effect-TS/effect/pull/11146) is ready for maintainer review. The seven focused suites and upstream automated checks passed, including the long corpus-tail regression. Switch the SDK when a compatible Effect release includes these APIs.
- [GUI client proposal](https://github.com/smithersai/gui/pull/45) carries the terminal, debugger and workbench clients and their UI packages. The [host cutover](https://github.com/smithersai/smithers/commit/322561a11fdacc5a942f803996d350f375ac1abe) serves versioned GUI assets through the real terminal, debugger, and workbench Worker in workerd. Release metadata verifies the browser’s sandbox command limit matches the host. The [staged workbench cutover](https://github.com/smithersai/smithers/commit/d12179572e0474633136e38c111e8cdc08d10841) removes 1,540 browser files and retains 168 modules the host uses. Its 36 mixed suites reproduced two existing parent failures: the visitor quota HTTP response and the missing app/project/add eval. Production cutover awaits a published GUI release and verification of the hosted service.
- [CI and Build](https://github.com/smithersai/smithers-ci/pull/7) combines the CLI contracts, Build tooling and Bazel site. The [Smithers consumer branch](https://github.com/smithersai/smithers/tree/codex/extract-ci-build-cutover) retains repository policy coverage and uses the published rc.23 versions for rehearsal. Upgrade its four pins and lockfile integrities together after the maintainer releases rc.24.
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

The combined CI release needs trusted publishing for smithers-ci via `smithers-mirror-release.yml` and @smthrs/build, @smthrs/targets and @smthrs/build-cli via `build-packages.yml` in smithersai/smithers-ci after the maintainer review. The three browser applications and private GUI component tarballs use GUI release assets.

The site’s broad documentation suite reported the same eight failing tests on the compiler cutover and on its unchanged parent (204 passed on each). The release packaging, workspace inventory, local CI runner and generated target/CI parity checks passed.

## Coordinated consumer rehearsal

The consumer installs the three Effect adapters at 0.1.0 and the four CI and Build packages at 1.0.0-rc.24. Five GUI libraries come from the web-2026-11-30 GitHub release. Each app declares its required library peers directly. Both locks record the SHA-512 of each verified release tarball.

The subsequent host revision b5b1775fc438170c6a1e4017d52f1079a96e9eba adds verified public repository source import after explicit admission. Smithers owns the source schema, Node and Cloudflare hosts, and storage. GUI owns the terminal admission and source views. The host browser integration exercises the release bundle against its actual local API.

A fresh Linux workspace resolved the real candidate archives under pnpm’s default transitive-URL policy and completed a frozen install. The rehearsal supplied the five future GUI URLs with their exact release bytes and staged the seven npm candidates in a loopback registry. It exempted these new versions from the waiting period in that fixture. Fresh public installation requires the same published bytes and the normal release-age policy.
