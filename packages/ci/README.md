# Smithers CI

<pre align="center">
███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗
██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝
███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗
╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║
███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║
╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝
</pre>

<p align="center"><strong>Compare fresh and cached CI runs on your own Git history.</strong></p>

<p align="center">
  <a href="https://ci.smithers.sh">Website</a> ·
  <a href="https://ci.smithers.sh/docs/getting-started/quickstart">Quickstart</a> ·
  <a href="https://ci.smithers.sh/docs/concepts/heads">Two Heads</a> ·
  <a href="https://ci.smithers.sh/docs/getting-started/agents">Connect an Agent</a> ·
  <a href="https://ci.smithers.sh/status">Status</a>
</p>

> **Release status:** `attach` and the factory commands below are not in a published release yet. [Inventory and replay](#inventory-and-replay) run today. Keep the version pin because npm’s `latest` tag is a bootstrap package with no executable.

## Overview

Start by listing the jobs Smithers can read. Then replay a commit in temporary copies of your repository to see which checks ran, which results matched and how long each run took.

---

<a id="quickstart-zero-repo-edits"></a>

## Quickstart

The published walkthrough uses TypeScript. Run it in a **trusted** checkout on Linux with Git, `bubblewrap` and Node.js 22.19+ (walkthrough tested on Node.js 26.15.1). On Node 26, use that tested version or newer. On macOS or Windows, use a Linux VM. For untrusted code, use an [isolated sandbox](https://ci.smithers.sh/docs/about/untrusted).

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

Attach one Smithers factory to any Git repository, with **no checked-in configuration**. Smithers folds your Git history commit by commit into a private, progressively refined Bazel-style target graph. A real-time classifier orders its checks, and it pairs fast speculative feedback (`unsafe head`) with deterministic verification (`safe head`). Every check runs in a confined sandbox.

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
smithers-ci repairs                   # Bisection probes and locked HEAD repairs
smithers-ci cache signals             # Cache events, agent fixes and model silences
smithers-ci sync --wait               # Fold the checkout's new commits into the line
smithers-ci watch                     # Stream live events (Ctrl-C disconnects without cancelling work)
smithers-ci detach                    # Stop following this repository (keeps private receipts)
```

### Two Heads & One Self-Healing Primitive

- **`unsafe head` (speculative):** Runs every commit's checks, highest risk first, through the real-time classifier. Merges advance immediately inside Smithers. Omitting checks early waits for a calibrated, certified classifier and is not available yet.
- **`safe head` (deterministic):** Backed by Smithers' Bazel-grade engine. Leapfrogs straight to the latest `unsafe head` and advances only when every required check passes deterministically. Hosted GitHub settlement, which fast-forwards `main` to `safe head`, is not available yet; the local CLI writes nothing to GitHub. Smithers **never** force-pushes GitHub `main`.
- **One recovery primitive, `bisect → lock HEAD → reorg + rebase`:** Handles `safe head` failures, catastrophic cache breaks, cold-audit failures, merge-queue withdrawals and local-first sync. A faulty optimization is corrected at the same revision without blaming contributors.

### Only Two Knobs (No Repo Config Files)

```sh
smithers-ci settings
smithers-ci settings set --confidence 99 --budget-minutes 60 --throughput balanced
```

- **Confidence (default `99%`):** The target share of genuinely failing changes caught early on `unsafe head`. It is never a probability that a pull request passes. Until enough history calibrates it, Smithers runs every check, highest risk first. At `100%`, every check runs early. Every required check passes on `safe head` at every setting.
- **CI budget, throughput and Ultra-Fast Mode:** Guides optional work; required verification and repairs always run. Under queue spikes, Ultra-Fast Mode groups low-risk pull requests using the classifier plus a veto-only model review, and marks every skipped interior commit **`UNRUN · Ultra-Fast Mode`**. Ultra-Fast Mode waits for certification and is not available yet; a local line has no merge queue.

### Cache Health & Model-Driven Silencing

Both the classifier and the strict Bazel engine route cache anomalies explicitly:

- **Catastrophic breaks** (false hits and missed regressions) **cannot be silenced**. They trigger immediate quarantine and `reorg + rebase`.
- **Actionable misses** become verified agent fixes to the private build graph.
- **Recurring expected patterns** (for example, an intentional `GIT_SHA` stamp that misses every two or three commits) can be silenced from repeat investigation by the model. Inspect and reverse them with `smithers-ci cache silences` and `smithers-ci cache unsilence <id> --reason "..."`.

Agent fixes and model silences need Smithers Cloud. The local CLI runs no model: it quarantines and repairs, and never silences.

### Connect Your Coding Agent (MCP)

```sh
smithers-ci mcp --factory             # Read-only stdio MCP (Claude Code, Codex, Cursor, Gemini CLI)
smithers-ci mcp --factory --allow-run # Adds sync and verify only (never settings changes)
```

The existing `smithers-ci mcp` (code-mode cell), `smithers-ci check` and `smithers-ci status <32-hex-run-id>` keep working.

## From a source checkout

### Diagnose a native Bun replay refusal

In a source checkout, a Linux replay can run a generated Bun install and check directly on one job
machine. If replay reports `the generated Bun steps do not match the job`, compare the workflow with
the target map from the same revision. The job must have no matrix or prerequisites. Its install and
check must each own one distinct target, in order, and both commands must match after trimming outer
whitespace. Replay rejects a mismatch before the native runner starts either command.

### Keep a build directory after a local check

In a source checkout, find the exact job machine name in `.smithers/WORKSPACE.smithers`. For example, to keep
the `lib` directory produced by the `checks` job in `ci.yml`, run

```sh
smithers-ci check --output-machine ci.yml:checks --output-root lib --json
```

This runs the full graph. A successful check on an unchanged checkout copies just that directory, including
restored files on cache hits. Look for `output.files` in the JSON report. Without either flag the default check
keeps its existing behavior. Supply the pair together, without `--base` or `--remote`. Use a fresh checkout or
move an existing output aside first. The command refuses an existing destination, a missing machine, an empty
directory, links and special files. Use portable file names made of letters, numbers, underscores, hyphens and
internal dots. Compare the result with the original build before relying on it. Keep Actions required.

### Compare existing Actions checks offline

Keep GitHub Actions required. From a source checkout, run
`node packages/ci/bin/smithers-ci.mjs compare --evidence .github/workflows/ci.yml runs.json`.
This reads two local files and writes JSON to stdout. It never runs the workflow, uploads artifacts, posts comments,
or changes a check. The bare `compare` and `compare --whatsabi` commands still preview workflow YAML.

Record one original workflow on one full commit per file. Use a clean checkout for each run, disable checkout
credential persistence, and collect results outside the untrusted job. Supply your own trusted receipts. This
command checks their consistency. It cannot authenticate them or infer job results from an aggregate run time.

- In the top-level JSON object, set `revision` to the full lowercase commit ID, `event` to `push` or
  `pull_request`, and `expectedFailure` to null for a passing build. For a negative control, set it to the SHA-256
  of a unique, stable assertion failure, without timing or runner paths.
- Include `baseline` (original Actions checks), `cold` (empty cache) and `warm` (same revision, retained cache).
  Each has its own `revision`, `event`, and `workflow` (SHA-256 of the original UTF-8 workflow file). Include
  `persistedCredentials: false`, `excludedSteps: []`, integer `wallMs` including setup, `setupMs`, and
  `firstFailureMs` measured from the same start, or null on success. List any omitted steps in `excludedSteps`.
- Within each run, `jobs` is an array. Each item has the YAML job ID in `job`, the original typed axis values
  in `matrix` (e.g. `{"node":22}` or `{}`), and `status` of `ran`, `reused` or `excluded`. Include
  `failure` (null on success or the observed assertion digest), `output` (digest of stable outputs, including test
  identities and results), and `artifacts` (digest of the sorted manifest of artifact names and content hashes,
  even for an empty list). Use lowercase hexadecimal SHA-256 digests throughout. Only successful warm jobs may be reused.

`matched` records parity on this revision, including detection of a deliberately planted failure. When every
warm job ran fresh, parity can still match with `reuse.status` of `none`. A bare `reused` claim gives `unknown`.
Neither produces timing deltas. Exit 0 means `accepted` is true for the requested comparison. Exit 1 blocks
missing, duplicate, excluded, mismatched or unsupported evidence. Exit 2 indicates a usage error. Branch and
path filters, conditional jobs and reusable workflows need separate review.

#### Verify reuse of a specific target

Append `--require-reuse` to fail if the proof is missing. Choose the job, typed variant and target before
running the experiment. For example, add this field to the top-level results object.

```json
{ "probe": { "job": "test", "matrix": { "node": 22 }, "target": "//:test" } }
```

1. Run `smithers-ci check --json` for this job in a clean checkout with an empty cache. Attach the complete
   JSON as `check` on this job in `cold.jobs`. Set `cold.generation` to the SHA-256 of the immutable cache
   snapshot identifier recorded by your trusted collector. Use an isolated cache with no other readers or
   writers and no fallback to shared results.
2. Start the warm run with a copy of this snapshot. Set `warm.source` to the same digest and attach its
   `check` to that job in `warm.jobs`. Record a partially reused job as `ran`. The selected target must
   hit with the same effective key. Both receipts must cover the same labels and agree on each key.
3. Inspect `reuse.status`. A verified hit identifies the target, typed leg, key and source generation.
   A fresh target, skipped or cancelled sibling, inconsistent retry verdict, stale or dirty checkout,
   disabled cache or missing key blocks the proof. Only accepted proofs include `coldDeltaMs` and
   `warmDeltaMs` for the original passing revision. Positive values mean the original checks finished sooner.

#### Verify a changed input and recovery

Use `--require-change` to also require a failing edit and a second, passing edit. Pick a declared input and a
separate cacheable target in the same invocation that does not depend on it. Add a top-level `change` object.

- Set `control` to the independent label, `path` to the SHA-256 of the repository-relative input path and
  `before` to the SHA-256 of its original contents. Change only that file between revisions.
- Set `broken` and `recovered` to two more complete comparison objects with the same workflow, event and
  job identities. Each needs `path` and `input` for that file's path and new contents digests. Use three
  distinct commits, contents and cold generations. Give **every** warm run a separate copy of the original
  cold snapshot. Keep the cold runs isolated from each other and from those copies.
- On the broken revision set `expectedFailure` to the assertion digest. The selected job alone must catch it,
  with only the chosen target failing in both Smithers receipts. On recovery set `expectedFailure` to null.
  The consumer must execute with a different key on each edit. The control must hit the original key in all
  three warm runs.

The report lists both trials under `change`. The comparator validates any supplied `probe` or `change`
even without a flag. Use the flag in automation so a missing section also fails. A verified change documents
the observed reruns under these conditions. It cannot establish why an observed-read record was rejected.
An unchanged declaration key is insufficient for this experiment. Keep the original checks required.

---

Local use requires no Cloud account. [Request a Smithers Cloud invite](https://ci.smithers.sh/invite).

[CLI Reference](https://ci.smithers.sh/docs/reference/cli) · [Troubleshooting](https://ci.smithers.sh/docs/troubleshooting) · [MIT License](./LICENSE)
