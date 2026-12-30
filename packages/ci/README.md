# Smithers CI

<pre align="center">
███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗
██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝
███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗
╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║
███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║
╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝
</pre>

<p align="center"><strong>CI that optimizes itself to your codebase.</strong></p>

<p align="center">
  <a href="https://ci.smithers.sh">Smithers CI</a> ·
  <a href="docs/getting-started/quickstart.md">Quickstart</a> ·
  <a href="#manual-setup">Manual setup</a> ·
  <a href="docs/cloud.md">Cloud</a>
</p>

Try the **local preview** in a trusted TypeScript repository on Linux with working bubblewrap and Git. Use Node.js 26.15.1 for this walkthrough. Start timing before checkout. Inspect the build graph before replay.

```sh
bunx smithers-ci@1.0.0-rc.31 inventory --json
```

With npm, run `npx smithers-ci@1.0.0-rc.31 inventory --json`. Keep the version pin. If npm’s `latest` package has no executable, use the exact package shown here. Check [which jobs ran](docs/getting-started/quickstart.md) and confirm the results agree before comparing times.

Leave room for the replay and its temporary copies. Smithers reserves 5 GB or 2% of the disk, whichever is larger.

## Overview

Smithers CI records which files each check reads so your existing CI can reuse passing results when those inputs match. It learns from past pull requests to run likely failures first, whichever coding agent you use.

Start with a TypeScript project. Run the [inventory](#1-inventory-your-ci) first to see which jobs Smithers can replay.

- **Reuse passing checks:** Skip unchanged checks and reuse passing results only when exact inputs match.
- **Find likely failures sooner:** Run high-risk checks first using past PRs. Predictions never skip required checks.
- **Start drafting while CI runs:** Start the next task while CI finishes. Merge only after every required check passes.
- **Bring your own agent:** Plugs into Claude Code, Codex, Cursor, OpenCode, Pi, Gemini CLI, Copilot, or Windsurf via MCP server or agent skill (`$smithers-ci`).
- **Configure CI as code:** Type-safe CI pipelines in TypeScript (`PACKAGE.ts`) that run identically locally and in CI—no YAML.

---

## Quickstart

Paste this into any coding agent:

```text
Read https://ci.smithers.sh/prompt.md and follow it to onboard me onto Smithers CI in this repository.
```

---

## Manual setup

Prerequisites: Linux with working `bubblewrap` (or a Linux VM on macOS/Windows), Git, and Node.js 26.15.1. Run only on repositories and commit history you trust (for untrusted code, see [untrusted repositories](docs/about/untrusted.md)).

### 1. Inventory your CI

```sh
npx --yes smithers-ci@1.0.0-rc.31 inventory
```

If the repository requires pnpm, run `pnpm dlx smithers-ci@1.0.0-rc.31 inventory`.

### 2. Verify the build graph before timing history

Follow the [graph verification guide](docs/getting-started/quickstart.md#verify-the-build-graph) and time the first paired result. For the extended comparison, ensure at least 11 first-parent commits are fetched (1 warmup + 10 measured):

```sh
git rev-list --first-parent --count --max-count=11 HEAD
npx --yes smithers-ci@1.0.0-rc.31 --commits 10
```

Smithers runs each commit twice in disposable copies—baseline vs. cached—and reports coverage, cache hits, timing, and mismatches (exits `1` if results disagree).

On main, [read the recommendation](docs/reference/cli.md#decide-whether-to-change-ci) before generating a workflow. Smithers can recommend keeping CI unchanged when savings in parallel work leave the wait almost unchanged. A short or incomplete replay explains what evidence is missing. Keep all required checks in place during any trial.

### 3. Generate your CI workflow

```sh
npx --yes smithers-ci@1.0.0-rc.31 setup --check
```

Exit code 1 means setup would change files. Setup uses existing Smithers targets or root scripts. Compare them with inventory before proceeding. For importing supported workflow jobs, preview `apply --check`. Run `npx --yes smithers-ci@1.0.0-rc.31 setup` to write the workflow. Review the diff and keep existing required checks enabled until outcomes match. Before enabling caching, declare dynamic environment reads with `SMITHERS_CI_ENV_INPUTS` or `inheritEnv` ([details](docs/concepts/github-actions.md#declare-environment-inputs)).

### 4. Connect your coding agent

- **MCP server:** `https://smithers.sh/<owner>/<repo>/mcp` (or `smthrs mcp login --origin https://smithers.sh --repo <owner>/<repo>` for stdio clients)
- **Agent skill:** `.agents/skills/smithers-ci/SKILL.md` (`$smithers-ci`)

See [Connect your coding agent](docs/getting-started/agents.md).

---

## Free vs. Smithers Cloud (Alpha)

Local and self-hosted CI are free. Smithers Cloud is an invite-only private alpha. Join the private waitlist with your email and a public GitHub repository URL. Joining the waitlist does not grant access.

[Smithers Cloud docs](docs/cloud.md) · [Request an invite](https://ci.smithers.sh/invite) · [Work with us](https://ci.smithers.sh/contact)

---

## Documentation

| Guide                                                       | What it covers                                                         |
| ----------------------------------------------------------- | ---------------------------------------------------------------------- |
| [Docs hub](docs/README.md)                                  | Overview of every Smithers CI feature and guide.                       |
| [Cheat sheet](docs/cheat-sheet.md)                          | One-page commands, flags, env vars, `PACKAGE.ts`, and MCP setup.       |
| [Quickstart](docs/getting-started/quickstart.md)            | 10-commit replay, prerequisites, exit codes, and `smithers-ci apply`.  |
| [Connect your coding agent](docs/getting-started/agents.md) | MCP server, `$smithers-ci` skill, and hosted onboarding prompt.        |
| [Run affected checks](docs/getting-started/affected.md)     | Incremental check runs after local edits.                              |
| [CI as code](docs/ci-as-code.md)                            | `WORKSPACE.ts` and `PACKAGE.ts` typed targets.                         |
| [Smithers Cloud](docs/cloud.md)                             | Plans, remote cache, co-builds, hosted runners, and split cache trust. |
| [Predictive CI](docs/predictive-ci.md)                      | Risk-ordered checks and the early pass signal.                         |
| [Caching & remote cache](docs/concepts/cache.md)            | Action cache, CAS, and self-hosted remote cache setup.                 |
| [GitHub Actions](docs/concepts/github-actions.md)           | Workflow generation, runner variables, and environment inputs.         |
| [How it works](docs/concepts/how-it-works.md)               | Inventory, sandboxing, read recording, and replay isolation.           |
| [Command reference](docs/reference/cli.md)                  | CLI commands, flags, environment variables, and exit codes.            |
| [Benchmarks](docs/about/benchmarks.md)                      | Measured repository replays and recording overhead.                    |
| [Untrusted repositories](docs/about/untrusted.md)           | Replaying untrusted code inside a Cloudflare Sandbox.                  |

## Keep a build directory after a local check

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

## Compare existing Actions checks offline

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

### Verify reuse of a specific target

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

### Verify a changed input and recovery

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
