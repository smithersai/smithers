# Smithers CI

**Compare fresh and cached CI runs on your own Git history.**

[Website](https://ci.smithers.sh) · [Quickstart](https://ci.smithers.sh/docs/getting-started/quickstart) · [Two Heads](https://ci.smithers.sh/docs/concepts/heads) · [Connect an Agent](https://ci.smithers.sh/docs/getting-started/agents) · [Status](https://ci.smithers.sh/status)

> **Release status:** `attach` and the factory commands below are not in a published release yet. [Inventory and replay](#inventory-and-replay) run today.

---

<a id="quickstart-zero-repo-edits"></a>

## Quickstart

The published walkthrough uses TypeScript. Run it in a **trusted** checkout on Linux with Git, `bubblewrap` and Node.js 22.19+ (walkthrough tested on Node.js 26.15.1). On Node 26, use that tested version or newer. On macOS or Windows, use a Linux VM. For untrusted code, use an [isolated sandbox](https://ci.smithers.sh/docs/about/untrusted).

Keep the version pin. The npm `latest` package has no executable.

From your repository root, list the jobs Smithers can read and the steps it can't replay.

```sh
npx --yes smithers-ci@1.0.0-rc.31 inventory
```

Inventory doesn't run your jobs or generate CI files. Check for missing jobs and unsupported steps. If every job is blocked, resolve the blockers before replay.

## Inventory and Replay

For JSON, run `npx smithers-ci@1.0.0-rc.31 inventory --json`. With Bun, use the same version.

```sh
bunx smithers-ci@1.0.0-rc.31 inventory --json
```

Replay executes code from your Git history. Check the disk that holds your temporary folder. Replay pauses below 5 GB or 2% free space, whichever is larger. Large jobs may need much more.

[Verify the build graph](https://ci.smithers.sh/docs/getting-started/quickstart#verify-the-build-graph) in a disposable copy. Then compare one commit with and without caching.

```sh
npx --yes smithers-ci@1.0.0-rc.31 --commits 1
```

Check which jobs ran and whether their results agree before comparing times. A full replay needs at least 11 first-parent commits. Smithers uses the oldest for warmup and measures the next ten.

```sh
npx --yes smithers-ci@1.0.0-rc.31 --commits 10
```

Keep your existing checks required. If you decide to [generate CI files](https://ci.smithers.sh/docs/getting-started/quickstart#make-it-your-ci), review the changes and check `.smithers/ci/NOT-REPRODUCED.txt` if present. Even a successful `apply` can omit jobs and their dependents.

For a guided walkthrough, paste this into your coding agent.

```text
Read https://ci.smithers.sh/prompt.md and follow it to onboard me onto Smithers CI in this repository.
```

## Factory commands (unreleased)

Attach one Smithers factory to any Git repository, with **no checked-in configuration**. Smithers folds your Git history commit by commit into a private, progressively refined Bazel-style target graph. It combines system-call tracing, synchronous runtime guards and an optimistic language server into one real-time classifier, and pairs fast speculative feedback (`unsafe head`) with deterministic verification (`safe head`).

```sh
smithers-ci attach
smithers-ci status
smithers-ci verify --wait
```

Smithers writes **no files** into your checkout (`git status` stays clean) and leaves your existing CI and GitHub settings untouched:

1. Folds your recent Git history (default: the last 100 commits) with the same `derive` state machine it uses on live pull requests.
2. Discovers languages, tests and existing CI obligations, refining coarse jobs into incremental targets inside private state.
3. Prints your three positions:

```text
Unsafe head  a0000000  speculative · integrated
Safe head    a0000000  verified · 18 passed fresh · 2 reused
GitHub       local only (no GitHub writes)
```

If a required check needs a runner or tool that isn't present (for example, a macOS job on Linux), `status` shows the blocker and keeps `safe head` unverified rather than faking a pass.

### Everyday Commands

```sh
smithers-ci status                    # Unsafe head, safe head, GitHub state, cache health and blockers
smithers-ci inspect HEAD              # Checks, original decision and attempts on an exact revision
smithers-ci check --unsafe            # Run every check of HEAD once; never a safe proof, moves no head
smithers-ci verify [OID] --wait       # Complete deterministic verification (safe head)
smithers-ci verify HEAD --cold --wait # Uncached cold verification (bisects and repairs on drift)
smithers-ci queue                     # Merge queue and UNRUN commits under Ultra-Fast Mode
smithers-ci repairs                   # Bisection probes, locked HEAD repairs and guard self-healing
smithers-ci cache signals             # Cache events, agent fixes and model silences
smithers-ci sync --wait               # Replay your local work onto the canonical safe head
smithers-ci watch                     # Stream live events (Ctrl-C disconnects without cancelling work)
smithers-ci detach                    # Stop following this repository (keeps private receipts)
```

### Two Heads & One Self-Healing Primitive

- **`unsafe head` (speculative):** Runs fast on every commit through the real-time classifier, the optimistic language server and synchronous runtime guards. Merges advance immediately inside Smithers.
- **`safe head` (deterministic):** Backed by Smithers' Bazel-grade engine. Leapfrogs straight to the latest `unsafe head` and advances only when every required check passes deterministically. When connected to GitHub, `main` fast-forwards to `safe head` by default. Smithers **never** force-pushes GitHub `main`.
- **One recovery primitive, `bisect → lock HEAD → reorg + rebase`:** Handles runtime-guard traps, `safe head` failures, catastrophic cache breaks, cold-audit failures, merge-queue withdrawals and local-first sync. A faulty optimization is corrected at the same revision without blaming contributors.

### Only Two Knobs (No Repo Config Files)

```sh
smithers-ci settings
smithers-ci settings set --confidence 99 --budget-minutes 60 --throughput balanced
```

- **Confidence (default `99%`):** The target share of genuinely failing changes caught early on `unsafe head`. It is never a probability that a pull request passes. Until enough history calibrates it, Smithers runs every check, highest risk first. At `100%`, every check runs early. Every required check passes on `safe head` at every setting.
- **CI budget, throughput and Ultra-Fast Mode:** Guides optional work; required verification, repairs and 24-hour cold audits always run. Under queue spikes, Ultra-Fast Mode groups low-risk pull requests using the classifier plus a veto-only model review, and marks every skipped interior commit **`UNRUN · Ultra-Fast Mode`**.

### Cache Health & Model-Driven Silencing

Both the classifier and the strict Bazel engine route cache anomalies explicitly:

- **Catastrophic breaks** (false hits and missed regressions) **cannot be silenced**. They trigger immediate quarantine and `reorg + rebase`.
- **Actionable misses** become verified agent fixes to the private build graph.
- **Recurring expected patterns** (for example, an intentional `GIT_SHA` stamp that misses every two or three commits) can be silenced from repeat investigation by the model. Inspect and reverse them with `smithers-ci cache silences` and `smithers-ci cache unsilence <id> --reason "..."`.

### Connect Your Coding Agent (MCP)

```sh
smithers-ci mcp --factory             # Read-only stdio MCP (Claude Code, Codex, Cursor, Gemini CLI)
smithers-ci mcp --factory --allow-run # Adds sync and verify only (never settings changes)
```

The existing `smithers-ci mcp` (code-mode cell), `smithers-ci check` and `smithers-ci status <32-hex-run-id>` keep working.

---

Local use requires no Cloud account. [Request a Smithers Cloud invite](https://ci.smithers.sh/invite).

[CLI Reference](https://ci.smithers.sh/docs/reference/cli) · [Troubleshooting](https://ci.smithers.sh/docs/troubleshooting) · [MIT License](./LICENSE)
