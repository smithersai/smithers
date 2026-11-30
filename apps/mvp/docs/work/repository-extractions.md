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

The extraction began at Smithers b27d6b95153a375ee7000625cc4253de0b2c7018. The GUI review now incorporates client changes through Smithers 28432fc2b50a, including repository selection, reconnect and waitlist behavior. The terminal runtime, container image, hosting APIs and server-side routing belong to Smithers.

## Verified destinations

- [Comments](https://github.com/smithersai/smithers-comments/commit/842525f4a28a265c19008aca013b6fc7aa807975) passed 43 tests and fresh ESM, CommonJS and command-line tarball installs. The standalone repository owns the source.
- [Code Storage](https://github.com/smithersai/effect-code-storage/commit/9e7811d6a293478f1ed480aeaba322d4690ce579) and [both local-first adapters](https://github.com/smithersai/effect-local-first/commit/ceaa7f07ae524c9547420be5d16e2b1ed4daa77f) built and passed their package and tarball tests. The [consumer cutover](https://github.com/smithersai/smithers/commit/a052fb5757241b3b434465524461da861c166a8b) passed a full frozen install using the Linux CI tarballs, browser checks and telemetry tests. Land it after fresh registry installs match the locks.
- [LemmaScript compatibility branch](https://github.com/smithersai/lemmascript/tree/smithers/v0.6.6) carries the patched compiler and regression fixtures on the upstream v0.6.6 base. New clones of the fork select this branch by default. Its [standalone verification](https://github.com/smithersai/lemmascript/actions/runs/46384645191) passed; the independent Linux campaign passed all 457 unit tests and the full Dafny fixture suite. The proof harness installs the immutable fork archive with a checked SHA-256 and the fork’s own npm lockfile. All 65 consumer harness tests passed on Linux after removal of the vendored compiler. The install and real positive/negative Dafny checks also passed on macOS.
- [Effect fuzz proposal](https://github.com/Effect-TS/effect/pull/11146) is ready for maintainer review. The seven focused suites and upstream automated checks passed, including the long corpus-tail regression. Switch the SDK when a compatible Effect release includes these APIs.
- [GUI client proposal](https://github.com/smithersai/gui/pull/45) carries the terminal, debugger and workbench clients and their UI packages. The [host cutover](https://github.com/smithersai/smithers/commit/322561a11fdacc5a942f803996d350f375ac1abe) serves versioned GUI assets through the real terminal, debugger, and workbench Worker in workerd. Release metadata verifies the browser’s sandbox command limit matches the host. The [staged workbench cutover](https://github.com/smithersai/smithers/commit/d12179572e0474633136e38c111e8cdc08d10841) removes 1,540 browser files and retains 168 modules the host uses. Its 36 mixed suites reproduced two existing parent failures: the visitor quota HTTP response and the missing app/project/add eval. Production cutover awaits a published GUI release and verification of the hosted service.
- [CI and Build](https://github.com/smithersai/smithers-ci/pull/7) combines the CLI contracts, Build tooling and Bazel site. The combined Smithers branch pins all four rc.24 candidates. The installed CLI passed the npx and bunx replay tests. The published rc.23 meanings of `smithers-ci inventory` and `smithers-ci replay` are preserved. The standalone variants now run under `smithers-ci cloud`. The [verified package build](https://github.com/smithersai/smithers-ci/actions/runs/46520131310) includes all seven Factory UI files in the installed CLI. A maintainer publishes the coordinated rc.24 release. The Factory UI includes a live audit timestamp. Match the registry integrity to the actual tag job’s tested archive before updating the final Smithers lock.
- [Prototype snapshot](https://github.com/smithersai/smithers/tree/b27d6b95153a375ee7000625cc4253de0b2c7018/apps/vibelang) and [desktop wrapper](https://github.com/smithersai/smithers/tree/b27d6b95153a375ee7000625cc4253de0b2c7018/apps/vibelang-desktop) are recoverable together on the archive/vibelang-factory-2026-11-30 branch, including the original lockfile and tooling. The desktop app has no live callers and its workspace entry has been removed. The deployed wiki reads and writes apps/vibelang/wiki on Smithers main. Leave the web app in service until Will decides whether to retire it.

## Combined Smithers cutover

The [combined consumer revision](https://github.com/smithersai/smithers/commit/0ccef3392b4d8ca3795eff6ca158b76657ec73d0) passed a clean pnpm frozen install and Bun’s frozen lock check. Both locks match the SHA-512 integrities of three adapter, four CI and Build, and five GUI archives. The [review bookmark](https://github.com/smithersai/smithers/commit/26aa84ae370508d0c0ec354ec440976425d39628) also includes the later documentation-only b95d9ca3 commit. The final run passed 223 terminal tests (four opt-in skips), 13 Playwright cases (five environment skips), the signed-in and anonymous PostgreSQL journey, and the macOS Docker and Chromium recovery tests. All 54 cold workspace checks passed.

The [hosted GUI verification](https://github.com/smithersai/gui/actions/runs/46519064398) ran twice on independent runners. All five library tarballs matched byte-for-byte. Both browser archives had SHA-256 `58b195dc33ecb67639470bbd13a6e0676a778855a0144a050c8ac9c16b7869a3`. The 777 browser files include the workbench build `web-2026-11-30+cfe413d4a5e4` and the host contract for Smithers 28432fc2b50a with a 3,600-second sandbox command limit. The terminal, debugger and workbench hosts all accepted and reused the archive. An incorrect digest was rejected. The five UI library hashes still match their consumer locks. Land the consumer changes after the registry packages and GUI release assets resolve at their public URLs, and reconcile newer source changes before switching ownership.

The final pre-release review includes Smithers [35ddcb88](https://github.com/smithersai/smithers/commit/35ddcb889832f86e1689d2f521893849e8348e15), including the hosting owner's ability to add an unlisted repository. Core owns the terminal host, native integration and Playwright navigation fixtures. [GUI 7a819fc6](https://github.com/smithersai/gui/commit/7a819fc6ea1f959686d1c1394a00b1a52771932a) owns the terminal browser code and UI assertions and runs those fixtures from the pinned host. The [hosted GUI archive](https://github.com/smithersai/gui/actions/runs/46536888232) has SHA-256 `40de8aca30f83bbe84844dc2b82c0e4977dc46b67d1be5e081bac423d06ebf6d`. Its five library tarballs retain their previous identities. The release-backed Linux terminal suite passed 225 tests, including native SFS, and 13 local Playwright tests passed. Separate opt-in runs covered native zmux, real Docker/Chromium terminal recovery and PostgreSQL account-bound requests.

The [hosted CI and Build archives](https://github.com/smithersai/smithers-ci/actions/runs/46537178797) include the corrected Go cache behavior. On Linux an ordinary confined shell leaves an absent cache alone. With an explicitly configured shared cache, a confined shell writes in its workspace and an unconfined shell leases the shared directory. Both locks use the four hosted tarballs, the three adapter tarballs and the five GUI library tarballs. Compare the published npm integrities to this review before landing. The tag workflow builds and publishes its own verified tarball, and the CI CLI's live Factory audit can change the generated UI bytes.

The Linux recorder can omit pathname mutations when a file is replaced concurrently. Its fixture recorded 1,200 completed calls, while independent reads of three raw traces found 1,098, 1,105 and 1,082 mutation records. The same test failed on the unchanged source and the [hosted rerun](https://github.com/smithersai/smithers-ci/actions/runs/46391851079/job/141762427067). Cache misclassification was not observed. This remains an open correctness issue for the CI maintainer.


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
