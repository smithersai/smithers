---
title: "Save a conversation or run as a flow"
description: "Choose instructions from a terminal chat, find the ones you repeat in Claude Code or Codex, or use a completed agent run. Review the Markdown flow, test it offline, run it on another input and export it as a skill."
---

When a coding task works, you can repeat it on another file. Use `/save-flow` in chat or `smthrs flow draft` from the shell. To find instructions you already repeat in Claude Code or Codex, [start with your history](#start-with-what-you-repeat). If you already have a completed Markdown run, skip to [saving a run](#save-a-completed-run).

Use the [terminal installer](./terminal-install.md) to get the CLI and its runtime. In setup, choose **1** to work in your project. A saved flow that edits files needs a Jujutsu workspace. You can test the instructions offline before running it.

## Start with a conversation

1. In your project, start `smthrs code --plugin workspace` (on 1.0.0-rc.30, use `smthrs code`). Ask “Fix the addition bug in math.js”. After it finishes, ask “Explain why the test failed before the fix”.
2. Type `/save-flow`. The latest eligible instruction you typed starts checked. Older chats did not record who sent a message. Those steps start unchecked because a button or agent may have supplied them. Use the arrows and Space to check the first one too. Press Enter.
3. Name it `fix-addition`. Tab through the fields. Leave `math.js` as the text to change, enter `total.js` as an example and choose read and edit access. Choose command access only if the task needs to run commands. Keep the current model when offered, or let each run choose one. The flow omits account names.
4. Press Enter. Review the example, access and both files. Your selected words and both input values go into the project. Check them for private details. Esc lets you go back. Press **y** to write the files.
5. Press **t** to check both inputs offline. Press **r** and enter another filename to start a new run. To remove an unchanged draft from the saved screen, press **u**.

If more than one thing changes between runs, fill in **Also change** and **Changed to** at the end of the form. Each text then becomes [a named input](#change-more-than-one-thing). Pressing **r** shows every input with its current text, so you edit only what differs.

**Before running a flow that edits files**, make sure the project is a Jujutsu workspace. Smithers uses `jj` to take a snapshot before an edit. If you want to enable Jujutsu in a plain directory or a Git checkout, run `jj git init --colocate` at the project root. Chat, saving the files and checking prompts offline do not need this setup.

The flow gives one agent the selected instructions in order. It leaves out replies, tool results and earlier approvals. Make sure the steps make sense without the rest of the conversation. The offline check verifies the task text. Only a real run can show whether a model solves the task.

### From the shell

Use `/conversation` in the chat to find its file. Set `conversation` to the file path. From the same project, list the eligible instructions, then use the numbers in that list. This example assumes an OpenAI API key and two eligible instructions.

```sh
smthrs flow draft "$conversation"
smthrs flow draft "$conversation" --name fix-addition --instructions 1,2 \
  --vary math.js --example total.js --access edit --model openai:gpt-4o-mini
```

The access options are `read`, `edit` and `run`. Each includes the preceding permissions. Choose a configured `provider:model` without an account suffix. Omitting `--model` uses normal flow routing, which may require another provider.

Review the proposal. Repeat the second command with `--digest` and the printed digest to write the exact files. Changing a choice requires a new review. Then try the saved flow.

```sh
smthrs flow test fix-addition
smthrs flow start fix-addition --data '{"args":"other.js"}' --wait
```

### Change more than one thing

Repeat `--vary` for each text that changes. Give one `--example` and one `--as` name for each, in the same order. Without `--as`, each input is named after its text, such as `math-js`. This example assumes you asked “Fix the addition bug in math.js, then run npm test”.

```sh
smthrs flow draft "$conversation" --name fix-file --instructions 1 --access run --model openai:gpt-4o-mini \
  --vary math.js --example total.js --as file \
  --vary "npm test" --example "npm run check" --as check
```

The proposal holds your sentence with each text replaced by its input. The old text becomes the default.

```md
---
description: "Fix the addition bug in [args.file], then run [args.check] (draft from a conversation)"
model: "openai:gpt-4o-mini"
capabilities: ["fs:read:**","fs:write:**","proc:spawn:*"]
metadata: {"smithers.input.file":"math.js","smithers.input.check":"npm test"}
disable-model-invocation: true
---

Fix the addition bug in [args.file], then run [args.check]
```

Start it with text by name. An input you leave out, or leave blank, has its default.

```sh
smthrs flow start fix-file --data '{"file":"other.js"}' --wait
```

The agent gets “Fix the addition bug in other.js, then run npm test”. Smithers puts each text in place once and evaluates nothing in it. It refuses a name the flow does not declare before it asks for approval. `smthrs flow test fix-file` checks every input changed, the first one changed with the others at their defaults, and the original text. It also lists each input and its default.

You can declare inputs in any Markdown flow by hand. Add `smithers.input.<name>` keys to `metadata` and write `[args.<name>]` in the instructions. A flow without these keys works as before. If you open such a flow as an agent tab in `smthrs`, the agent reads the defaults with the instructions and takes other values from your messages.

## Start with what you repeat

Claude Code and Codex keep a `history.jsonl` of the prompts you sent. `flow draft` reads one and lists the instructions you keep repeating.

```sh
smthrs flow draft ~/.claude/history.jsonl    # or ~/.codex/history.jsonl
```

```text
Repeated instructions. This file does not say who sent them or how they ended. Choose only your own:
   412  do atomic conventional commits
        80 conversations, 52 days, last 2026-12-27
  1920  Review cart.ts for bugs
        6 conversations, 5 days, last 2026-12-20. "cart.ts" also said "tax.ts"
```

The number is the line where the instruction first appears. New prompts can regroup the list, so list again if a number is no longer offered. Draft from it as you would from a conversation. Leave out `--vary` when nothing changes between runs. The flow keeps your words exactly and takes an optional `note`, such as “Skip the lockfile”.

```sh
smthrs flow draft ~/.claude/history.jsonl --name commit --instructions 412 --access run
smthrs flow draft ~/.claude/history.jsonl --name commit --instructions 412 --access run --digest <digest>
smthrs flow test commit
smthrs flow start commit --data '{"note":"Skip the lockfile"}' --wait
```

| Listed | Not listed |
| --- | --- |
| The same words in 3 or more conversations on 2 or more days, ignoring case and punctuation | Anything sent on one day only, such as a message an agent sent to every session |
| Text that differs in one word that keeps changing | Slash commands, `!` shell lines, prompts under 3 words or with pasted text |
| The 50 most repeated | Text with a credential or a path outside this project, by number and reason only |

The file is read on this machine and sent to no model. Only you can list it: the command refuses an agent. Prompts from every folder count, so read a draft before you save it in a shared project. Smithers recognizes repeated words, not repeated meaning: “commit this” and “save my work” stay apart.

## Export a flow as a skill

A flow runs in Smithers. A skill gives the same instructions to Claude Code, Codex or [Pi](#use-it-in-pi). `flow skill` checks the flow against its contract, then shows the skill and a digest.

```sh
smthrs flow skill commit --for claude --description "Use for: commit my work"
smthrs flow skill commit --for claude --description "Use for: commit my work" --digest <digest>
```

| Option | Effect |
| --- | --- |
| `--for claude` | Write `.claude/skills/<name>/SKILL.md`. Start it with `/<name>`. |
| `--for codex` | Write `.agents/skills/<name>/SKILL.md`. Start it with `$<name>`. |
| `--global` | Write to your home folder instead, for every project. |
| `--name <name>` | Name the skill something other than the flow. |
| `--description <text>` | Say what the skill does and when to use it. |

Only you can start a skill made from a drafted or saved flow. To let the agent choose it, delete `disable-model-invocation: true` from `flow.mdx` before you export.

A skill states what the flow was allowed to do. It cannot enforce it: the agent's own permissions decide. The export leaves out the flow's model. It never replaces a skill, so move or rename an old one first. To undo an export, delete the skill's folder.

### Use it in Pi

Pi can load the skill that `--for codex` writes. For a saved flow named `fix-addition`, preview the skill first. Review the proposed files, then replace `DIGEST` with the printed digest in the second command.

```sh
smthrs flow skill fix-addition --for codex --description "Fix the addition bug in a file"
smthrs flow skill fix-addition --for codex --description "Fix the addition bug in a file" --digest DIGEST
```

To use it in another checkout, copy only `.agents/skills/fix-addition/`. Read `SKILL.md` there, then run Pi from the project root with a new filename.

```sh
pi --no-tools --no-mcp --skill .agents/skills/fix-addition/SKILL.md -p "/skill:fix-addition third.js"
```

Keep `--skill`. Without it, `pi -p` in a new checkout can send `/skill:fix-addition` to the model as plain text. Pi uses its own configured model.

This first run has no tools, so Pi cannot read or change `third.js`. When you are ready to let Pi work on the file, remove `--no-tools`. Smithers permissions and approvals do not carry over, so check Pi's settings first and review its changes. To let Pi read the results of your Smithers runs, [connect the MCP server](./guides/wire-the-mcp-server.md#read-runs-without-write-tools).

## Save a completed run

`smthrs flow save` turns one completed agent run into a Markdown flow. The flow keeps the task and replaces the part you name with an input called `args`. It writes nothing until you accept the digest of the files you reviewed.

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
| Each recorded input produces its exact task text | Whether the provider or credential works |
| The original text is gone from the changed task | Whether the capabilities are enough for the task |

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
| `skill_name_invalid` | Pass `--name` with lowercase letters, digits and single hyphens. |
| `skill_text_expanded` | Rewrite the text that Claude Code would run or replace when it loads the skill, such as `` !`command` `` or `$1`. Update the flow's contract too. |
| `skill_exists` | Choose another `--name`, or move the existing skill. |
| `skill_unreadable` | Shorten `--description`. |
| `input_name_invalid` | Give each `--as` its own lowercase name of up to 32 letters, digits, `-` or `_`, starting with a letter. `args` is taken. |
| `already_parameterized` | The flow already takes `[args]` or named inputs. Start it with other input. |
| `template_without_input` | Add `[args]` to your `--template`. |
| `input_not_separated` | The second input still contains the first. Change `--example` or `--template`. |
| `private_text` | Remove the credential, machine path or hidden character. Use `--template` if it is in the task. |
| `task_too_large` | Shorten the task with `--template`. The limit is 64 KiB. |
| `capabilities_undeclared` | Name each capability the saved flow needs with `--capability`. If it needs none, add `capabilities: []` to the original flow, run it again, then save the new run. |
| `capability_not_held` | Name only capabilities the original flow declared. |
| `flow_exists` | Choose another `--name`. |
| `unsafe_flow_path` | Make the folder the message names a real directory, not a link. |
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
