---
title: "Save a run as a flow"
description: "Turn a completed agent run into a Markdown flow that takes new input: review the files, accept their digest, check them offline, rerun, and undo."
---

`smthrs flow save` turns one completed agent run into a Markdown flow. The flow keeps the task and replaces the part you name with an input called `args`. It writes nothing until you accept the digest of the files you reviewed.

`flow save` and `flow test` are not in the published CLI yet. Install a [source checkout](https://github.com/smithersai/smithers/blob/main/CONTRIBUTING.md) and its dependencies, then run these commands in your own project with `node /path/to/smithers/packages/smithers/bin/smithers.mjs` in place of `smthrs`.

```text
completed run
      |  flow save            show the files and a digest, write nothing
      v
   proposal
      |  flow save --digest   write exactly those files
      v
.smithers/flows/<name>/
      |  flow test            check two inputs offline, no model
      |  flow start           new run, new plan, new input
      v
   new run
```

## Produce a run you can save

Skip this step if you already have a completed run of a Markdown flow. Otherwise create `.smithers/flows/summarize/flow.mdx`:

```md
---
description: Summarize a test result.
model: openai:gpt-4o-mini
capabilities: []
---

Summarize the arguments in one sentence.
```

Run it. This calls the model you name, so [configure its credential](./reference/cli/README.md) first:

```bash
smthrs flow start summarize --data '{"args":"Three tests passed"}' --wait
```

When the run completes, the terminal lists a `flow save` command under `Next`. Run it as printed to see a proposal. The terminal lists it only when that command would propose a flow. To find an earlier run, use `smthrs runs list --status completed`, then `smthrs runs show <run-id>`.

## Review the proposal

Name the flow:

```bash
smthrs flow save <run-id> --name test-summary
```

The run's `args` becomes the part that changes. To change only part of it, copy that text into `--vary`:

```bash
smthrs flow save <run-id> --name test-summary --vary "Three tests passed"
```

You must pass `--vary` when the run had any input besides `args`, or when the flow's instructions also contain the `args` text. Without it, the command refuses and prints the task so you can copy from it.

The proposal shows the input, the capabilities, the source run, the digest and every file in full. For the run above, `flow.mdx` is:

```md
---
description: "Summarize a test result. (saved from summarize)"
capabilities: []
model: "openai:gpt-4o-mini"
disable-model-invocation: true
---

Summarize the arguments in one sentence.

# Task

Where the instructions above mention arguments, they mean this task.

[args]

# Input

This run's args value replaces [args] everywhere above. If there is no args value, stop and say so.
```

Read the task and the capabilities. To change the proposal, run the command again with:

| Option | Effect |
| --- | --- |
| `--template <text or @file>` | Use your edited task. Write `[args]` where the input goes. |
| `--capability <pattern>` | Declare fewer capabilities than the original flow. Repeatable. It cannot add one. |
| `--description <text>` | Set the line `flow list` shows. |
| `--example <text>` | Set the second input the offline check uses. The default is `another-value`. |

## Accept it

Repeat the command with the digest you reviewed. The proposal prints this command under `Next`:

```bash
smthrs flow save <run-id> --name test-summary --digest <digest>
```

Keep every option you passed for the proposal, including `--vary`.

The digest covers the run, the flow name and every byte of both files. If any of them differ, the command writes nothing. It never replaces a file or follows a link.

An agent can propose a save. Accepting one needs a person.

## Check it and run it again

```bash
smthrs flow test test-summary
smthrs flow start test-summary --data '{"args":"Two tests failed"}' --wait
```

`flow start` creates a new run with its own plan and approval. The saved flow holds no answer, transcript, approval or grant from the original run.

## What `flow test` proves

`flow test` finds the saved flow in your project, runs it on the in-memory flow engine with an offline step in place of the agent, and compares the task text with `fixtures/contract.json`.

| Checked | Not checked |
| --- | --- |
| The flow is discovered and loads | Whether a model answers well |
| Each of two inputs produces its exact task text | Whether the provider or credential works |
| The first input is gone from the second task | Whether the capabilities are enough for the task |

It exits 1 when the task text differs from the contract, and names the case and the first line that differs. If you edit `flow.mdx` on purpose, update the `task` text of each case in `fixtures/contract.json` too.

## Which runs you can save

A run must meet all of these:

- It completed on this machine, and its final answer is recorded.
- It ran a Markdown flow, not a `flow.ts` or `flow.vibe` module. A scripted demonstration such as `smthrs try` is not an agent run.
- It is an original run, not a child or a later round of another run.
- Its approved plan and full input are still recorded, with nothing redacted or cut short.
- Its flow has not changed since the run.

## Fix a refusal

| Code | What to do |
| --- | --- |
| `run_not_found` | Check the ID with `smthrs runs list`, in the same project. |
| `run_not_saveable` | Read the reason in the message. Usually, run the flow again and save the new run. |
| `vary_required`, `vary_not_found` | Pass `--vary` with text copied exactly from the task. |
| `already_parameterized` | The flow already takes `[args]`. Start it with other input. |
| `template_without_input` | Add `[args]` to your `--template`. |
| `input_not_separated` | The second input still contains the first. Change `--example` or `--template`. |
| `private_text` | Remove the credential, machine path or hidden character. Use `--template` if it is in the task. |
| `task_too_large` | Shorten the task with `--template`. The limit is 64 KiB. |
| `capabilities_undeclared` | Name each capability the saved flow needs with `--capability`. If it needs none, add `capabilities: []` to the original flow, run it again, then save the new run. |
| `capability_not_held` | Name only capabilities the original flow declared. |
| `flow_exists` | Choose another `--name`. |
| `unsafe_flow_path` | Make `.smithers/flows` a real directory, not a link. |
| `digest_mismatch` | The proposal changed. Review it again and use the new digest. |
| `person_only` | Run the command yourself, outside an agent session. |
| `flow_contract_missing` | The flow has no `fixtures/contract.json`. `flow save` writes one. |
| `flow_contract_invalid`, `flow_contract_unreadable` | Restore `fixtures/contract.json` from version control. |
| `flow_contract_failed` | Repair the flow, or update the contract if you meant the change. |

The credential check matches known shapes. Read both files before you commit or share them.

## Undo it

Delete the flow's directory:

```bash
rm -r .smithers/flows/test-summary
```

Past runs and the original flow stay as they were. To give the flow to a teammate instead, [share it as a pack](./packs.md).
