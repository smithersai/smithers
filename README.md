<!-- Generated from apps/site/src/data/project.json by apps/site/scripts/generate-project-copy.mjs. -->

<pre align="center">
███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗
██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝
███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗
╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║
███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║
╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝
</pre>

<p align="center"><strong>Automate maintaining your codebase</strong></p>

Smithers maintains your codebase. It turns issues into tested changes for you to review. Flows beside your code define how.

## Fast CI for agents (`smithers-ci`)

Speed up existing GitHub Actions and local test loops with syscall-verified caching (`smthrs-observe`, Linux 5.19+), Lean 4 reference specs, and 0 mismatches across all measured replays ([ci.smithers.sh](https://ci.smithers.sh)):

```bash
bunx smithers-ci --commits 5
```

## Open Smithers (`smithers.sh`)

Open [smithers.sh](https://smithers.sh) in your browser (public GitHub repositories under 100 files and 4 MiB).
Explore files, review diffs and runs, fork in one click, or attach your own agent (Claude Code, Codex, Antigravity, Cursor) over BYOA MCP.
Follow the [app quickstart](https://smithers.sh/docs/quickstart/).

For local execution and authoring, use the CLI and libraries described below.

## Supported platforms

Smithers needs Node.js 22.19 or later. The release candidate is certified on Linux with Node 26.4.0. See the [support matrix](https://smithers.sh/docs/reference/support-matrix/).

## Install

The libraries install from npm; start with the
[Flows quickstart](./packages/smithers/flows/docs/quickstart.md). Install the `@smthrs/cli` package from npm to get the `smthrs` command
([Installation](https://smithers.sh/docs/installation/#install-the-cli)):

```bash
npm install -g @smthrs/cli
```

## Get started

Run these commands from your project directory. Before launching, edit the
scaffolded flow and configure the credential its `model:` field requires.
The [CLI quickstart](https://smithers.sh/docs/cli-quickstart/) covers each step.

```bash
smthrs init change
smthrs flow start change
```

> [!TIP]
> Ask your agent to help you figure out how Smithers can help you and your project, based on everything it knows about you.

## The Smithers ecosystem

Smithers (`smithersai/smithers`, [smithers.sh](https://smithers.sh)) is the general-purpose core of the `smithersai/*` ecosystem: durable TypeScript and VibeLang workflows with a build system's cache (`smthrs` CLI, `@smthrs/*` Effect SDK, approvals, retries, Smithers Cloud coding factory, MCP, and wiki/audit/home projections).

| Layer | Repository | Role |
| --- | --- | --- |
| **Core platform** | [`smithersai/smithers`](https://github.com/smithersai/smithers) ([smithers.sh](https://smithers.sh)) | Durable workflow engine, `smthrs` CLI, `@smthrs/*` Effect SDK, and Smithers Cloud coding factory (this repository). |
| **Language layer** | [`smithersai/vibelang`](https://github.com/smithersai/vibelang) ([vibelang.sh](https://vibelang.sh)) | Domain-specific language layer (`.vibe`) on TypeScript and Effect; powers VibeLang durable flows and workspace packages. |
| **Incremental CI** | [`smithersai/smithers-ci`](https://github.com/smithersai/smithers-ci) ([ci.smithers.sh](https://ci.smithers.sh)) | Kernel-recorded incremental CI (`smthrs-observe`), replay benchmarking, cached GitHub Actions workflows, and Lighthouse backpressure (CLI package also in [`packages/ci/`](./packages/ci/README.md)). |
| **CI dispatch** | [`smithersai/action`](https://github.com/smithersai/action) | Official GitHub Action delegating repository CI workflows to Smithers Cloud. |
| **VCS & sandbox hub** | [`smithersai/hub`](https://github.com/smithersai/hub) | Layer 1 CitC VCS Hub and sandbox coordination layer (content-addressed blobs, stacked changesets, overlays, Hub-to-Hub sync, Lean 4 verified invariants). |
| **PTY multiplexer** | [`smithersai/zmux`](https://github.com/smithersai/zmux) ([smithers.sh/smithersai/zmux](https://smithers.sh/smithersai/zmux)) | Headless Zig PTY session multiplexer daemon (`zmuxd`) over UNIX-domain JSON-RPC 2.0. |
| **Headless Claude PTY** | [`smithersai/claude-p`](https://github.com/smithersai/claude-p) ([docs](https://smithersai.github.io/claude-p/)) | Drives interactive Claude Code inside an in-process `zmux` PTY session for reliable headless execution. |
| **Native browser MCP** | [`smithersai/dangerouslyusebrowser`](https://github.com/smithersai/dangerouslyusebrowser) ([Dub](https://dangerouslyusebrowser.smithers.sh)) | Chromium fork exposing native browser internals through C++20 N-API bindings and an `incur` MCP server. |
| **WASM terminal** | [`smithersai/ghostty-effect`](https://github.com/smithersai/ghostty-effect) | Effect v4 and VibeLang terminal emulator over `libghostty-vt` WebAssembly (Effect rewrite of `ghostty-web`). |
| **Supporting tooling** | [`smithersai/webui`](https://github.com/smithersai/webui), [`smithersai/smithers-fusions`](https://github.com/smithersai/smithers-fusions) | Supporting runtime and research tooling. |

Smithers is language-agnostic and general-purpose. Alongside the `smithersai/*` repositories themselves, public coding factories running on Smithers Cloud include the Tevm Ethereum stack ([`evmts/guillotine`](https://github.com/evmts/guillotine), [`evmts/zevm`](https://github.com/evmts/zevm), [`evmts/voltaire`](https://github.com/evmts/voltaire), [`evmts/tevm`](https://github.com/evmts/tevm), and [`evmts/stax`](https://github.com/evmts/stax)). See [The Smithers ecosystem](./docs/architecture/ecosystem.md) for architecture details.

## Documentation

Read the [Smithers documentation](https://smithers.sh/docs/) for tutorials, guides, and the full reference. For the top-level build API, keep the [Smithers API cheat sheet](./packages/smithers/build/targets/docs/reference/cheat-sheet.md) handy: one file of TypeScript examples covering the whole `Smithers.*` surface. Inside this monorepo, browse the [library catalog](./docs/libraries.md), the [applications index](./apps/README.md), and the [ecosystem overview](./docs/architecture/ecosystem.md).

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for local setup, testing, and pull request guidance.

## License

Smithers is MIT licensed. See [LICENSE](./LICENSE) for details.

## Join our community

Join the [Smithers community on Telegram](https://t.me/+ANThR9bHDLAwMjUx).
