---
lifecycle: evergreen
owner: Will
verified: 2026-12-06
---

# The Smithers ecosystem

Smithers is a general-purpose platform for durable agent workflows, content-addressed build caching, and coding-factory automation. It works across languages, build systems, and repositories.

This repository (`smithersai/smithers`) is the core monorepo. Companion repositories under `smithersai/*` provide the language layer, incremental CI workflows, VCS/sandbox coordination, and native terminal and browser runtime primitives.

## How the repositories compose

```text
Language layer
  smithersai/vibelang (.vibe on TypeScript + Effect)
          |
          v
Core workflow engine & coding factory (this repository)
  smithersai/smithers (https://smithers.sh)
  - smthrs CLI + @smthrs/* Effect SDK (durable flows, step cache, approvals, retries)
  - Smithers Cloud coding factory (apps/mvp, apps/sh), MCP, wiki/audit/home projections
          |
          +------------------------------+------------------------------+
          v                              v                              v
Incremental CI & automation      VCS & sandbox hub          Agent runtime primitives & UI
  smithersai/smithers-ci           smithersai/hub             smithersai/zmux (Zig PTY daemon)
  (ci.smithers.sh, packages/ci)    (Layer 1 CitC VCS Hub)     smithersai/claude-p (headless Claude PTY)
  smithersai/action                                           smithersai/dangerouslyusebrowser (Dub)
  (GitHub Actions dispatch)                                   smithersai/ghostty-effect (WASM terminal)
                                                              smithersai/webui, smithersai/smithers-fusions
```

## Repository map

### Core workflow engine and coding factory

| Repository | Site / Docs | Role |
| --- | --- | --- |
| [`smithersai/smithers`](https://github.com/smithersai/smithers) (this repo) | [smithers.sh](https://smithers.sh), [docs](https://smithers.sh/docs/) | Durable TypeScript and VibeLang workflows with a build system's cache: `smthrs` CLI, `@smthrs/*` Effect packages, approvals, retries, Smithers Cloud coding factory, MCP, and wiki/audit/home projections. |

### Language layer

| Repository | Site / Docs | Role |
| --- | --- | --- |
| [`smithersai/vibelang`](https://github.com/smithersai/vibelang) | [vibelang.sh](https://vibelang.sh) | Domain-specific language layer (`.vibe`) on TypeScript and Effect; compiles on a forked TypeScript 7 Go compiler and powers VibeLang durable flows and Smithers workspace packages. |

### Incremental CI and automation

| Repository | Site / Docs | Role |
| --- | --- | --- |
| [`smithersai/smithers-ci`](https://github.com/smithersai/smithers-ci) | [ci.smithers.sh](https://ci.smithers.sh) | Kernel-recorded incremental CI (`smthrs-observe`, Linux 5.19+), replay benchmarking, generated cached GitHub Actions workflows, and Lighthouse backpressure. The `smithers-ci` npm CLI package also lives in [`packages/ci/`](../../packages/ci/README.md). |
| [`smithersai/action`](https://github.com/smithersai/action) | [GitHub](https://github.com/smithersai/action) | Official GitHub Action that dispatches repository workflows to Smithers Cloud and monitors their durable runs. |
| [`smithersai/hub`](https://github.com/smithersai/hub) | [GitHub](https://github.com/smithersai/hub) | Platform-agnostic Layer 1 CitC VCS Hub and sandbox coordination layer in Effect v4 + VibeLang (content-addressed blobs, stacked changesets, overlays, Hub-to-Hub sync, and Lean 4 verified invariants). |

### Agent runtime primitives and interfaces

| Repository | Site / Docs | Role |
| --- | --- | --- |
| [`smithersai/zmux`](https://github.com/smithersai/zmux) | [smithers.sh/smithersai/zmux](https://smithers.sh/smithersai/zmux) | Headless Zig PTY session multiplexer daemon (`zmuxd`) over UNIX-domain JSON-RPC 2.0. Supplies retained terminal sessions inside Smithers sandboxes (`apps/sh`) and local agent sessions. |
| [`smithersai/claude-p`](https://github.com/smithersai/claude-p) | [smithersai.github.io/claude-p](https://smithersai.github.io/claude-p/) | Drives interactive Claude Code inside an in-process `zmux` PTY session for reliable headless execution with `claude -p`-shaped `text`, `json`, and `stream-json` output. |
| [`smithersai/dangerouslyusebrowser`](https://github.com/smithersai/dangerouslyusebrowser) (Dub) | [dangerouslyusebrowser.smithers.sh](https://dangerouslyusebrowser.smithers.sh) | Chromium fork exposing native browser internals through C++20 N-API bindings, single-use sandbox auth, QuickJS plugins, and an `incur` MCP server. |
| [`smithersai/ghostty-effect`](https://github.com/smithersai/ghostty-effect) | [GitHub](https://github.com/smithersai/ghostty-effect) | Effect v4 and VibeLang terminal emulator over Ghostty's `libghostty-vt` WebAssembly engine (Effect rewrite of `ghostty-web`). |
| [`smithersai/webui`](https://github.com/smithersai/webui) | [GitHub](https://github.com/smithersai/webui) | Supporting web runtime and interface tooling. |
| [`smithersai/smithers-fusions`](https://github.com/smithersai/smithers-fusions) | [GitHub](https://github.com/smithersai/smithers-fusions) | Supporting runtime and research tooling. |

## Public production factories

Smithers is completely general-purpose and is not tied to any single language, runtime, or domain. Alongside the `smithersai/*` repositories themselves, flagship public coding factories running on Smithers Cloud include the Tevm Ethereum stack:

- [`evmts/guillotine`](https://github.com/evmts/guillotine)
- [`evmts/zevm`](https://github.com/evmts/zevm)
- [`evmts/voltaire`](https://github.com/evmts/voltaire)
- [`evmts/tevm`](https://github.com/evmts/tevm)
- [`evmts/stax`](https://github.com/evmts/stax)

## Inside this monorepo

- [Core, clients, and hosts](core-clients-hosts.md): how the headless core, local-first clients, and hosts compose across platforms.
- [Library catalog](../libraries.md): which `@smthrs/*` Effect package to reach for before hand-rolling runtime or UI code.
- [Applications index](../../apps/README.md): every application under `apps/` (`apps/mvp`, `apps/sh`, `apps/site`, `apps/tui`, `apps/debugger`, and supporting sites).
- [Contributing guide](../../CONTRIBUTING.md): package layout, target graph rules, testing, and release gates.
