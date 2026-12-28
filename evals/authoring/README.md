# Authoring fine-tune

Assets and build targets for the Smithers workflow-authoring fine-tune on
Fireworks (Kimi K3). This directory holds the supervised fine-tuning (SFT)
dataset and declares the operations that validate, upload, and train on it as
first-class build-system targets, so none of them is a copy-paste shell command.

## Layout

| Path                   | What it is                                                     |
| ---------------------- | -------------------------------------------------------------- |
| `data/pilot-sft.jsonl` | The pilot SFT dataset: 10 OpenAI chat-format rows.             |
| `validate.ts`          | Chat and workspace-import gate. Exit code is the verdict.      |
| `validate.test.ts`     | Regression tests for the validator's rejections.               |
| `PACKAGE.ts`           | The targets below.                                             |

## What the validator rejects

`firectl` uploads each row verbatim, so the gate refuses anything that must not
reach Fireworks or a trained model:

- a row or message that is not a JSON object;
- any top-level key besides `messages`, and any message key besides `role` and
  `content`;
- a row whose last turn is not `assistant`, or with no `user` turn before it;
- content with a host home path (`/Users/<name>`, `/home/<name>`,
  `C:\Users\<name>`, `~/`, `~<name>/`) or a
  credential shape (Fireworks, OpenAI-style, GitHub, AWS, Slack, private key).
- assistant code that imports a missing `@smthrs/*` workspace package, a
  path absent from that package's public exports, or an export whose target
  file does not exist, using a literal specifier. This includes import types
  such as `import("@smthrs/flow").Flow` and `typeof import("@smthrs/flow")`.

Each problem names its row, message, and rule. It never quotes row text, key
names, or values, because a rejected row may hold a credential and the gate's
output lands in terminal and build logs.

The import gate parses assistant TypeScript and reads the root `workspaces` list
and package manifests. It selects export targets using `node`, `import` or
`require`, and `default` conditions in manifest order; type-only imports also
enable `types`. Exact exports and more specific patterns take precedence,
including blocked paths. Packages without `exports` must resolve to a real
legacy entry point (`main` or `index`) or subpath. The gate checks that the
selected target is a file; it does not typecheck or execute the assistant code.

Reference repository files by repo-relative path, such as
`examples/ralph-loop.jsx`.

## Targets

Deterministic, cache-eligible, and part of `ci`:

- `//evals/authoring:test` — checks chat shape, sensitive content, and public
  workspace imports. Run it with `pnpm exec smithers-build test
  '//evals/authoring:test'`.
- `//evals/authoring:validatorTest` — proves the validator rejects the rows it
  must.
- `//evals/authoring:check` — typechecks the validator, its tests, and the
  benchmark.

Irreversible Fireworks operations. Each is a
[`ToolRun`](../../packages/smithers/build/docs/reference/targets/tool-run.md): never
cached, gated to the `run` verb so it can never enter a `ci` graph, and backed
by the `FIREWORKS_API_KEY` secret rather than a literal credential.

- `//evals/authoring:datasetUpload` — `firectl dataset create`. Depends on
  `test`, so a malformed dataset never reaches the account. Uploading
  a name that already exists fails, by design.
- `//evals/authoring:sftLaunch` — `firectl supervised-fine-tuning-job create`
  on `kimi-k3`. Every run starts a new billed job. It needs 32 GPUs of
  fine-tuning quota; the pilot account tier allows 16.
- `//evals/authoring:sftLaunchPilot` — the same job on Llama 3.1 8B, which fits
  the pilot quota. Use it to prove the dataset-to-checkpoint path first. Every
  run also starts a new billed job.

Both launch targets train on the uploaded `pilot-sft-v0` dataset, and neither
uploads it. Run `datasetUpload` once first, then launch explicitly, for example:

```
pnpm exec smithers-build run '//evals/authoring:sftLaunchPilot'
```

## Prerequisites for the operations

The `firectl` CLI must be installed and signed in (`firectl signin`), and
`FIREWORKS_API_KEY` must be set in the environment. `firectl` refuses mutating
commands when it detects it is running inside an AI agent, so run the operation
targets from a human shell.

## Not yet here

The offline authoring benchmark harness (deterministic graders plus the
live-model runner) still lives at
`~/Desktop/fireworks-smithers-finetune/work/benchmark/harness`. It imports
`zod` and `typescript`. This directory is already a workspace package that
declares `typescript`, so the follow-up is to move the harness here, declare
`zod`, and wire its suite as a `ci` target.
