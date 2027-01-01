# Smithers CI

**Drop-in, self-optimizing CI built from first principles.**

Attach one Smithers factory to any Git repository, with **no checked-in configuration**. Smithers folds your Git history commit by commit into a private, progressively refined Bazel-style target graph. It combines system-call tracing, synchronous runtime guards and an optimistic language server into one real-time classifier, and pairs fast speculative feedback (`unsafe head`) with deterministic verification (`safe head`).

[Website](https://ci.smithers.sh) · [Quickstart](https://ci.smithers.sh/docs/getting-started/quickstart) · [Two Heads](https://ci.smithers.sh/docs/concepts/heads) · [Connect an Agent](https://ci.smithers.sh/docs/getting-started/agents) · [Status](https://ci.smithers.sh/status)

> **Release status:** `attach` and the factory commands below are not in a published release yet. [Inventory and replay](#inventory-and-replay) run today.

---

## Quickstart (Zero Repo Edits)

> **Prerequisites & Trust:** Run locally only in a **trusted** checkout on Linux with `bubblewrap`, Git, Node.js 22.19+ (walkthrough tested on Node.js 26.15.1), and at least 5 GB (or 2%) of free disk space. A Linux VM works on macOS and Windows. Git history executes code: for untrusted repositories, use an [isolated sandbox](https://ci.smithers.sh/docs/about/untrusted). Keep the version pin: npm’s `latest` tag is a bootstrap package with no executable.

Run the verified pinned command from [ci.smithers.sh/#attach](https://ci.smithers.sh/#attach), or with `smithers-ci` installed:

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

## Everyday Commands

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

## Two Heads & One Self-Healing Primitive

- **`unsafe head` (speculative):** Runs fast on every commit through the real-time classifier, the optimistic language server and synchronous runtime guards. Merges advance immediately inside Smithers.
- **`safe head` (deterministic):** Backed by Smithers' Bazel-grade engine. Leapfrogs straight to the latest `unsafe head` and advances only when every required check passes deterministically. When connected to GitHub, `main` fast-forwards to `safe head` by default. Smithers **never** force-pushes GitHub `main`.
- **One recovery primitive, `bisect → lock HEAD → reorg + rebase`:** Handles runtime-guard traps, `safe head` failures, catastrophic cache breaks, cold-audit failures, merge-queue withdrawals and local-first sync. A faulty optimization is corrected at the same revision without blaming contributors.

## Only Two Knobs (No Repo Config Files)

```sh
smithers-ci settings
smithers-ci settings set --confidence 99 --budget-minutes 60 --throughput balanced
```

- **Confidence (default `99%`):** The target share of genuinely failing changes caught early on `unsafe head`. It is never a probability that a pull request passes. Until enough history calibrates it, Smithers runs every check, highest risk first. At `100%`, every check runs early. Every required check passes on `safe head` at every setting.
- **CI budget, throughput and Ultra-Fast Mode:** Guides optional work; required verification, repairs and 24-hour cold audits always run. Under queue spikes, Ultra-Fast Mode groups low-risk pull requests using the classifier plus a veto-only model review, and marks every skipped interior commit **`UNRUN · Ultra-Fast Mode`**.

## Cache Health & Model-Driven Silencing

Both the classifier and the strict Bazel engine route cache anomalies explicitly:

- **Catastrophic breaks** (false hits and missed regressions) **cannot be silenced**. They trigger immediate quarantine and `reorg + rebase`.
- **Actionable misses** become verified agent fixes to the private build graph.
- **Recurring expected patterns** (for example, an intentional `GIT_SHA` stamp that misses every two or three commits) can be silenced from repeat investigation by the model. Inspect and reverse them with `smithers-ci cache silences` and `smithers-ci cache unsilence <id> --reason "..."`.

## Connect Your Coding Agent (MCP)

```sh
smithers-ci mcp --factory             # Read-only stdio MCP (Claude Code, Codex, Cursor, Gemini CLI)
smithers-ci mcp --factory --allow-run # Adds sync and verify only (never settings changes)
```

The existing `smithers-ci mcp` (code-mode cell), `smithers-ci check` and `smithers-ci status <32-hex-run-id>` keep working.

## Inventory and Replay

These commands run in the published release today. Inspect which CI jobs Smithers can replay:

```sh
bunx smithers-ci@1.0.0-rc.31 inventory --json
```

With npm, run `npx smithers-ci@1.0.0-rc.31 inventory --json`. Before timing history, [verify the build graph](https://ci.smithers.sh/docs/getting-started/quickstart#verify-the-build-graph). A full replay needs at least 11 first-parent commits: Smithers uses the oldest for warmup and measures the next ten. Check which jobs ran and whether results agree before comparing times.

```sh
bunx smithers-ci@1.0.0-rc.31 inventory             # List jobs and unsupported steps.
bunx smithers-ci@1.0.0-rc.31 replay --commits 1    # Check one pair after warmup before extending to ten.
bunx smithers-ci@1.0.0-rc.31 apply                 # Generate CI files for supported jobs.
```

Or paste this into any coding agent:

```text
Read https://ci.smithers.sh/prompt.md and follow it to onboard me onto Smithers CI in this repository.
```

---

Local use requires no Cloud account. [Request a Smithers Cloud invite](https://ci.smithers.sh/invite).

[CLI Reference](https://ci.smithers.sh/docs/reference/cli) · [Troubleshooting](https://ci.smithers.sh/docs/troubleshooting) · [MIT License](./LICENSE)
