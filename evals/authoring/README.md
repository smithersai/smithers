# Authoring dataset

A supervised fine-tuning (SFT) dataset that teaches a model to write Smithers
flows, and the gate that keeps it correct. Every row is a request and the
TypeScript module that answers it.

## Layout

| Path                   | What it is                                                           |
| ---------------------- | -------------------------------------------------------------------- |
| `data/pilot-sft.jsonl` | The pilot dataset: 10 rows in the OpenAI chat format.                |
| `validate.ts`          | The dataset gate. Its exit code is the verdict.                      |
| `validate.test.ts`     | Proves the gate rejects what it must.                                |
| `corpus.test.ts`       | Typechecks and runs every assistant turn.                            |
| `bench/`               | Times the validator on the full dataset and on one row.              |
| `bunfig.toml`          | Loads `.vibe` modules, which the workspace packages contain.         |
| `package.json`         | Declares every package an assistant turn imports.                    |
| `PACKAGE.ts`           | The targets below.                                                   |

## Rows

Rows 2 to 9 are file flows, the shape `.smithers/flows/<name>/flow.ts` holds:

- The default export is a literal `Flow.make("<name>", { ... })` with a
  `description`, `capabilities`, and `effects`. Discovery reads those from the
  source text. It gives any other default export the `*` capability.
- A step that needs judgment is an `AgentAction`. A step that computes is a
  `Node.map`.
- `layer` exports the implementations the flow calls. The host supplies the
  model, the engine, and the sandbox.

Row 1 brings its own host, because its request is to run in CI without an API
key. Row 10 is an event reducer, not a flow.

Two sequencing calls differ in when the next step starts:

| Call                             | What can start while `first` runs                                     |
| -------------------------------- | --------------------------------------------------------------------- |
| `Node.andThen(first, next)`      | Nothing in `next`.                                                    |
| `Node.bindPlanned(first, build)` | Steps nested in the built node that do not use the result of `first`. |

Use `andThen` when the next step ignores the result of the first.

To change a row, edit its source, then write the whole line with
`JSON.stringify`. Add a scenario to `corpus.test.ts` for a new row.

## What the gate rejects

A trainer reads each line verbatim, so `validate.ts` refuses:

- a blank line, a line that is not JSON, and a line that is not exactly what
  `JSON.stringify` writes. `JSON.parse` keeps only the last of two equal keys,
  so a repeated key would ship a value nothing checked;
- a row that repeats an earlier one;
- a row or message that is not a JSON object, any top-level key besides
  `messages`, and any message key besides `role` and `content`;
- turns that do not alternate `user` and `assistant`, after at most one leading
  `system`, or that do not end with `assistant`. There is no `tool` role,
  because a tool message needs a `tool_call_id`;
- a message that is only a template token, such as `<CHEATSHEET_V0>`;
- a host path: a home directory in Unix, Windows, or `~` form, `/root/`,
  `/var/folders/`, or `/private/tmp/`. A web URL's own path is allowed;
- a credential shape: Fireworks, OpenAI-style, GitHub, GitLab, AWS, Google,
  Slack, Stripe, npm, Hugging Face, a private key, a JSON Web Token, or a
  password in a URL. The list covers common formats, not every secret;
- an assistant turn that has a Markdown fence or a syntax error;
- an assistant import of a missing `@smthrs/*` package, a path its `exports` do
  not publish, or an export whose file does not exist. This covers import types
  such as `typeof import("@smthrs/flow")`.

Each problem names its row, message, and rule. It never quotes row text, key
names, or values, because a rejected row may hold a credential and the output
lands in build logs. A row number is the line number in the file.

Check another file with `bun validate.ts <path>`.

## Targets

| Target                              | What it does                                                          |
| ----------------------------------- | --------------------------------------------------------------------- |
| `//evals/authoring:test`            | The gate. Runs `validatorTest` and `corpusTest` first.                |
| `//evals/authoring:validatorTest`   | Runs `validate.test.ts` and the benchmark's workload test.            |
| `//evals/authoring:corpusTest`      | Runs `corpus.test.ts`.                                                |
| `//evals/authoring:check`           | Typechecks the validator, the tests, and the benchmark.               |
| `//evals/authoring:bench`           | Times the validator. Never cached.                                    |
| `//evals/authoring:security`        | Reviews the diff against `origin/main`.                               |
| `//evals/authoring:securityAudit`   | Reviews every file.                                                   |

CI and the release gates run `test` and `check`:

```sh
pnpm exec smthrs test '//evals/authoring:test'
```

Everything is offline. The corpus suite scripts the model and runs the real flow
engine and agent loop.

## Training

No target uploads this dataset or trains on it. The earlier ones called
`firectl dataset create` and `firectl supervised-fine-tuning-job create`.
Fireworks has [retired dataset creation](https://docs.fireworks.ai/guides/security_compliance/secure_training/byob.md)
and [accepts no new managed jobs](https://docs.fireworks.ai/fine-tuning/fine-tuning-models.md).
Its replacement, the
[Training API](https://docs.fireworks.ai/fine-tuning/migrate-from-managed-training.md),
reads a local JSONL file, so there is nothing to upload.

A target that starts training must:

- depend on `test`;
- bind its key with `Smithers.HttpSecret` and `Smithers.SecretOrigin`, as
  [`ToolRun`](../../packages/smithers/build/docs/reference/targets/tool-run.md)
  shows;
- name the output model after the dataset's content digest, so a corrected
  dataset cannot be mistaken for an earlier one.

Ten rows with no held-out set can prove that a training path works. They cannot
show that training helped.
