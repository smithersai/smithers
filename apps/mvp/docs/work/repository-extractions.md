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

Keep the Worker and headless contracts, CLI, TUI, maintainer app and product documentation with Smithers. The GUI repository owns the browser clients and their five UI packages. Defer separate repositories for jj-ffi and @smthrs/secrets.

The extraction began at Smithers b27d6b95153a375ee7000625cc4253de0b2c7018. The GUI review now incorporates client changes through Smithers 35ddcb889832, including repository selection, reconnect, waitlist and hosting-owner admission. The terminal runtime, container image, hosting APIs and server-side routing belong to Smithers.

## Verified destinations

- [Comments](https://github.com/smithersai/smithers-comments/commit/842525f4a28a265c19008aca013b6fc7aa807975) passed 43 tests and fresh ESM, CommonJS and command-line tarball installs. The standalone repository owns the source.
- [Code Storage](https://github.com/smithersai/effect-code-storage/commit/9e7811d6a293478f1ed480aeaba322d4690ce579) and [both local-first adapters](https://github.com/smithersai/effect-local-first/commit/ceaa7f07ae524c9547420be5d16e2b1ed4daa77f) built and passed their package and tarball tests. The [consumer cutover](https://github.com/smithersai/smithers/commit/a052fb5757241b3b434465524461da861c166a8b) passed a full frozen install using the Linux CI tarballs, browser checks and telemetry tests. Land it after fresh registry installs match the locks.
- [LemmaScript compatibility branch](https://github.com/smithersai/lemmascript/tree/smithers/v0.6.6) carries the patched compiler and regression fixtures on the upstream v0.6.6 base. New clones of the fork select this branch by default. Its [standalone verification](https://github.com/smithersai/lemmascript/actions/runs/46384645191) passed; the independent Linux campaign passed all 457 unit tests and the full Dafny fixture suite. The proof harness installs the immutable fork archive with a checked SHA-256 and the fork’s own npm lockfile. All 65 consumer harness tests passed on Linux after removal of the vendored compiler. The install and real positive/negative Dafny checks also passed on macOS.
- [Effect fuzz proposal](https://github.com/Effect-TS/effect/pull/11146) is ready for maintainer review. The seven focused suites and upstream automated checks passed, including the long corpus-tail regression. Switch the SDK when a compatible Effect release includes these APIs.
- [GUI client proposal](https://github.com/smithersai/gui/pull/45) carries the terminal, debugger and workbench clients and their UI packages. The [host cutover](https://github.com/smithersai/smithers/commit/322561a11fdacc5a942f803996d350f375ac1abe) serves versioned GUI assets through the real terminal, debugger, and workbench Worker in workerd. Release metadata verifies the browser’s sandbox command limit matches the host. The [staged workbench cutover](https://github.com/smithersai/smithers/commit/d12179572e0474633136e38c111e8cdc08d10841) removes 1,540 browser files and retains 168 modules the host uses. Its 36 mixed suites reproduced two existing parent failures: the visitor quota HTTP response and the missing app/project/add eval. Production cutover awaits a published GUI release and verification of the hosted service.
- [CI and Build](https://github.com/smithersai/smithers-ci/pull/7) combines the CLI contracts, Build tooling and Bazel site. The combined Smithers branch pins all four rc.24 candidates. The [installed CLI](https://github.com/smithersai/smithers-ci/actions/runs/46537178797/job/142271427908) passed all 13 npx and bunx replay tests on the Actions tarballs used by the combined lock. The published rc.23 meanings of `smithers-ci inventory` and `smithers-ci replay` are preserved. The standalone variants now run under `smithers-ci cloud`. The [verified package build](https://github.com/smithersai/smithers-ci/actions/runs/46537178797) includes all seven Factory UI files in the installed CLI. A maintainer publishes the coordinated rc.24 release. The [hosted release checks](https://github.com/smithersai/smithers-ci/actions/runs/46537178797) pack on Ubuntu 24.04 and exercise confined consumers on a separate stock Ubuntu 22.04 host. The Zig compiler version is pinned. The generated workflow fixture checks the public package’s two independent CLI versions. The Factory UI includes a live audit timestamp. Match the registry integrity to the actual tag job’s tested archive before updating the final Smithers lock.
- [Prototype snapshot](https://github.com/smithersai/smithers/tree/b27d6b95153a375ee7000625cc4253de0b2c7018/apps/vibelang) and [desktop wrapper](https://github.com/smithersai/smithers/tree/b27d6b95153a375ee7000625cc4253de0b2c7018/apps/vibelang-desktop) are recoverable together on the archive/vibelang-factory-2026-11-30 branch, including the original lockfile and tooling. The desktop app has no live callers and its workspace entry has been removed. The deployed wiki reads and writes apps/vibelang/wiki on Smithers main. Leave the web app in service until Will decides whether to retire it.

## Combined Smithers cutover

The [combined consumer revision](https://github.com/smithersai/smithers/commit/2df18dccdf3e7e00ae144902ca82dba85a869726) passed a fresh frozen pnpm install and Bun’s frozen lock check. Both locks match the verified GitHub Actions bytes for all twelve packages. The host passed 225 tests and 13 browser cases. Separate runs exercised signed-in and visitor PostgreSQL journeys, native SFS, the macOS Docker terminal and Chromium recovery. All 54 cold graph checks and all 91 packaging and boundary tests passed. The installed Build CLI preserves all three Go cache cases: a missing cache for a plain confined shell, a workspace-local cache for an explicit opt-in, and a shared lease for an unconfined job that requests one.

Two independent [hosted GUI builds](https://github.com/smithersai/gui/actions/runs/46536888232) produced byte-identical copies of all five package tarballs and the 777-file browser archive with SHA-256 `40de8aca30f83bbe84844dc2b82c0e4977dc46b67d1be5e081bac423d06ebf6d`. The archive records workbench build `web-2026-11-30+f8246876fe96`, Smithers SDK 35ddcb889832 and a 3,600-second sandbox command limit. All five GUI libraries retain their checked package digests. Land the consumer changes after the registry packages and GUI release assets resolve at their public URLs, and reconcile newer source changes before switching ownership.

On GUI revision 2249d0f8, the [native macOS GUI job](https://github.com/smithersai/gui/actions/runs/46519064911/job/142202556880) built the app and reported 130 failing test names. Every name and all 115 Swift assertion locations also failed on GUI main at 816fe6f6 before extraction. The session-persistence case that timed out in the preceding run passed on both revisions. The browser builds and the iOS simulator, iOS device-slice and Android builds passed.

The Linux recorder can omit pathname mutations when a file is replaced concurrently. Its fixture recorded 1,200 completed calls, while independent reads of three raw traces found 1,098, 1,105 and 1,082 mutation records. The same test failed on the unchanged source and the [hosted rerun](https://github.com/smithersai/smithers-ci/actions/runs/46391851079/job/141762427067). Cache misclassification was not observed. All three a9060471 native recorder jobs passed, including [Ubuntu latest](https://github.com/smithersai/smithers-ci/actions/runs/46520131225/job/142207862854). The intermittent completeness issue remains open.


## First npm publications

Use the verified Linux release archives. The first three adapter versions are
0.1.0. Publishing and trusted-publisher setup require an authenticated npm
maintainer. Use the `next` dist-tag for Comments and publish TanStack DB before Electric, which depends on it. All four initial packages use `release.yml` in their owning GitHub repository and the `npm-publish` environment for trusted publishing.

| Package | Verification run | SHA-256 of publishable archive |
| --- | --- | --- |
| smithers-comments@1.0.0-rc.18 | [Comments](https://github.com/smithersai/smithers-comments/actions/runs/46383465007) | `603606f99aa9b2709d80254d4d830781785528cdb813cb181749ce786298c0c9` |
| @smthrs/effect-code-storage | [Code Storage](https://github.com/smithersai/effect-code-storage/actions/runs/46379561734) | `14441c447880a4c31f3a1c1ecee09705d09efeef26bf8104d9400250388613c2` |
| @smthrs/effect-tanstack-db | [Local-first](https://github.com/smithersai/effect-local-first/actions/runs/46379583158) | `b9d2db86597dba7e6ca627d9966697895d168a42d94e563836a166e9be777ee6` |
| @smthrs/effect-electric | [Local-first](https://github.com/smithersai/effect-local-first/actions/runs/46379583158) | `9db520636d487df4308b47abd785f8dba0edf2b6286aa9ed756aeeb7344b1edb` |

Verify the npm trusted-publisher bindings for smithers-ci via `smithers-mirror-release.yml` and @smthrs/build, @smthrs/targets and @smthrs/build-cli via `build-packages.yml` in smithersai/smithers-ci after the maintainer review. The three browser applications and [five private GUI component tarballs](https://github.com/smithersai/smithers/commit/0560bf5aa1edd5a769832f6d580b78dc7b7fb91c) use release assets from smithersai/gui. Their first proposed tag is `web-2026-11-30`.

The site’s broad documentation suite reported the same eight failing tests on the compiler cutover and on its unchanged parent (204 passed on each). The release packaging, workspace inventory, local CI runner and generated target/CI parity checks passed. In the combined checkout, the aggregate CI selector exceeded its 120-second deadline during concurrent runs. The full independent inventory passed all 20 tests and all 69 distinct selections within their original deadlines. The aggregate took 16.7 seconds in that run. A separate comparison on the same Linux host took 19.9 seconds for the combined selection and 103.9 seconds for the parent workspace’s selection.
