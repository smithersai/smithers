# Run agents on your Mac

> Install smthrs and open a coding agent in your repository, then build, test and push a feature with a durable flow on your Codex subscription.

This guide uses the coding CLI on macOS. For Smithers CI replay, use the [Linux quickstart](https://smithers.sh/docs/quickstart/) on a Linux VM or runner with working bubblewrap. The [Mac team host](https://smithers.sh/docs/self-host/) is still planned.

## Start in your terminal

On macOS or Linux, install Smithers for your account. The installer downloads and checks Node.js if needed. It leaves your shell profile alone.

```sh
curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh | sh
```

Open your project and run `~/.smthrs/bin/smthrs`. If no model is connected, choose an available sign-in or enter a key for this session. The terminal asks before edits and commands. Commands you approve can read that key. Add `-c` to continue your last conversation or `-r` to choose one. See [the installer guide](https://github.com/smithersai/smithers/blob/main/packages/smithers/docs/terminal-install.md) for upgrades, repair and removal.

To skip the menu, [connect a model](#connect-a-model) in your shell. Run `~/.smthrs/bin/smthrs` in place of `smthrs tui` below.

### With npm

Use the installer above for a tested set of dependencies. With a global npm install, an incompatible version of Effect can stop the first reply. If you see “Worker stopped unexpectedly”, run the installer and start `~/.smthrs/bin/smthrs`.

Open an agent in a repository you already have. The terminal agent needs **Node.js 26.15.1 or later**. Check with `node --version`.

```sh
npm install -g @smthrs/cli@1.0.0-rc.29
```

### Connect a model

Smithers uses a login or key you already have. Set up one of these in the shell where you will start the agent.

| Account | Set up | What Smithers does |
| --- | --- | --- |
| ChatGPT subscription through Codex | Run `codex login`, then `export SMITHERS_OPENAI_AUTH=chatgpt` | Uses the Codex login only after you set this variable. Signing in to Codex is not enough. |
| Claude subscription through Claude Code | Run `claude auth login` and leave `ANTHROPIC_API_KEY` unset | Finds the login without another setting. |
| Provider API key | Set the provider's variable, such as `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` | Bills that key for each model call. |

### Open your repository

```sh
cd path/to/your/repo
smthrs tui
```

The agent edits files and runs commands without asking. To confirm each one, start with `smthrs tui --approve ask` instead.

If the command says it needs a newer Node.js, upgrade Node.js. You can also set `SMITHERS_BUN` to the path of a Bun executable. If it says no model is available, return to [Connect a model](#connect-a-model) and use the same shell.

### Ask for something you can check

```text
Find an untested edge case, add a test for it, then run the tests and show me the result.
```

Read the diff and run the tests yourself before you commit.

### Unreleased: start with `smthrs`

The installer also provides the session shortcuts below. The practice repair, browsing without a model and saving a flow from chat are not in the published CLI yet. Install a [source checkout](https://github.com/smithersai/smithers/blob/main/CONTRIBUTING.md) and its dependencies. Use Node.js 26.4 or newer, or set `export SMITHERS_BUN="$(command -v bun)"` with Bun installed. From your project directory, use `node /path/to/smithers/packages/smithers/bin/smithers.mjs` in place of `smthrs`.

```sh
cd path/to/your/repo
smthrs
```

The agent asks before edits and most commands. Press **y** to allow one or **n** to refuse it.

If no model is connected, a menu opens first. When Codex or Claude Code is installed and signed out, the menu can run its sign-in command in the same terminal. Press Ctrl+C to cancel a sign-in and return to the menu. A ChatGPT login you choose there lasts for that session; set `SMITHERS_OPENAI_AUTH=chatgpt` to keep using it.

Without those tools, you can enter an OpenAI or Anthropic API key for this session. The terminal hides your typing. Model requests use your API account. For a walkthrough without an account, choose the practice repair. Press Enter to look around first. Files, shell commands and `/` commands work without a model. Type `/login` or `/connect` to connect one. If you write a message first, pressing Enter opens setup. Your message stays a draft until you return to the conversation and press Enter again.

Continue the latest conversation in the directory with `smthrs -c`, or pick one with `smthrs -r`.

To repeat the task on another file, type `/save-flow`. Choose your instructions and the access the task needs. Pick the words to replace on each run. For multiple inputs, enter a second or third change and its example. Each input starts with the original words. Review the files and press **y** to save. Press **t** to test the inputs offline or **r** to run the flow. A flow that edits files needs a Jujutsu workspace for snapshots. See [Save a conversation](https://github.com/smithersai/smithers/blob/main/packages/smithers/docs/save-as-flow.md).

## Build a durable coding flow

The rest of this guide runs a coding agent as a flow you can inspect and resume. It does not use the terminal agent.

Suppose you want a coding agent to implement a real function with unit tests in a local repository, using your existing Codex subscription instead of juggling API keys, and without ever letting the agent touch `git push` or move `main`.

That is what we are building in this tutorial. You will create a tiny Node project (`slug`), drop a Smithers coding flow into it, launch a durable run, inspect the working-copy diff, run the tests, and commit the result yourself.

```text
+-------------------------------------------------+     +-------------------------------+
| AGENT ZONE (local, durable, resumable)          |     | YOUR CHECK & SHIP             |
|                                                 |     |                               |
| 1. smthrs generate flow coding                  |     | 3. smthrs change diff         |
|         |                                       |     |         |                     |
|         v                                       |     |         v                     |
| 2. smthrs flow start coding (Codex login)       | --> | 4. node --test                |
|         |                                       |     |         |                     |
|         v                                       |     |         v                     |
| .flows/ SQLite journal --> Working copy (jj @)  |     | 5. jj describe & jj git push  |
|   (Crash? smthrs runs resume <id>)              |     |                               |
| [AGENT STOPS HERE: no commit, no push]          |     +-------------------------------+
+-------------------------------------------------+
```

_The local coding loop: smthrs runs the coding agent durably through SQLite and stops at the working copy so you inspect, test, and push_

## What you need before starting

- **Node.js 22.19.0 or later** (check with `node --version`; see [Install Smithers](https://smithers.sh/docs/installation/) for platform notes).
- **Jujutsu (`jj`) and `jq`:** on macOS with Homebrew, run `brew install jj jq`.
- **An active Codex login** on this Mac.

## Step 1. Install `@smthrs/cli` and verify the machine

Install the `@smthrs/cli` package from npm (which provides the `smthrs` binary) and run `smthrs doctor` before touching any code:

```sh
npm install -g @smthrs/cli@1.0.0-rc.29
smthrs --version
smthrs doctor
```

`smthrs --version` prints your installed 1.0 version. `smthrs doctor` checks Node, `jj`, flow discovery, and provider credentials without modifying your disk. Fix any `fail` line before moving on.

## Step 2. Build a tiny sandbox project

First, tell Jujutsu who you are (replace with your own name and email):

```sh
jj config set --user user.name 'Your Name'
jj config set --user user.email you@example.com
```

Now create a minimal ES module project with one file and an initial commit:

```sh
mkdir slug
cd slug
printf '{"name":"slug","type":"module","scripts":{"test":"node --test"}}\n' > package.json
printf 'export const name = "slug"\n' > index.js
jj git init .
jj describe -m 'Initial tiny project'
jj new
```

Why `jj new` at the end? That leaves your initial commit cleanly sealed and gives the coding agent a fresh working-copy change (`@`) to edit.

## Step 3. Add the coding flow and point it at Codex

Generate a starter coding flow inside the repository:

```sh
smthrs generate flow coding
```

This creates `.smithers/flows/coding/flow.ts` and adds `.flows/` to `.gitignore`. The generated values depend on your environment. Open the file and set both `seat` and `model` to `"openai:gpt-6-sol"` for this Codex walkthrough. Keep credentials out of source files.

Now tell Smithers to route OpenAI seats through your local ChatGPT/Codex login and clear any API keys from this shell:

```sh
export SMITHERS_OPENAI_AUTH=chatgpt
unset ANTHROPIC_API_KEY OPENAI_API_KEY AI_GATEWAY_API_KEY
```

:::note[There are no dumb questions]
**Q: Why unset the API keys?**
A: Smithers picks your Codex subscription cleanly when `SMITHERS_OPENAI_AUTH=chatgpt` is set and no provider API keys compete in the environment. A failed subscription never silently falls back to billing an API key.

**Q: Why does the flow live inside `.smithers/flows/` instead of my home directory?**
A: Because a flow is part of your repository's engineering contract. Committing `.smithers/flows/coding/flow.ts` lets teammates and CI run the same typed flow.
:::

Check the plan before starting the agent. Planning loads your local flow and shows the actions it requests without calling the model.

```sh
smthrs flow plan coding
```

Look for `flow: coding` and review the requested permissions. Resolve any errors before starting the run.

## Step 4. Launch the coding agent

Give the flow a concrete, verifiable task and an explicit boundary ("do not commit or push"):

```sh
smthrs flow start coding --data '{"args":"Add an exported slugify(text) function to index.js with tests in index.test.js using node:test and node:assert/strict. Lowercase text, replace spaces with hyphens, remove punctuation, trim hyphens. Actually write code and tests, run node --test. Do not commit, approve, merge, land or move main."}'
```

The command attaches while the agent plans, writes code, and runs tests (about a minute for this task), then prints the durable receipt and run ID:

```text
_tag: Accepted
receiptId: "approve:plan-1"
runId: run-1
```

Inspect the finished run using the `runId` your terminal printed:

```sh
smthrs runs show run-1
```

Wait until you see `status: completed`. If a run fails or stops early, `smthrs runs show run-1` prints the diagnosis.

:::tip[Under the hood: crash-safe by default]
Every step of that run is journaled inside `.flows/` (SQLite). If your terminal closes or you kill the process mid-run, the work is not lost. Run `smthrs runs resume run-1` to pick up the exact same execution where it stopped.
:::

## Step 5. Inspect the diff and run the tests yourself

Never trust an agent's summary alone. Read the full diff and execute the test suite directly:

```sh
smthrs change diff
node --test
```

Your diff will contain:
- `.gitignore` and `.smithers/flows/coding/` from Step 3,
- edits to `index.js` adding `slugify(text)`, and
- the new `index.test.js` test suite.

Read every line. Confirm the tests actually exercise edge cases (punctuation, leading/trailing spaces, uppercase) and pass under `node --test`.

## Step 6. Commit and push with your own tools

Once you are satisfied with the code, commit and push with Jujutsu (0.46 or later; check `jj --version`). Replace `/path/to/your/origin.git` with your real remote, or skip `jj git remote add` if `origin` already exists:

```sh
jj git remote add origin /path/to/your/origin.git
jj describe -m 'Add slugify'
jj bookmark set main -r @
jj new
jj git push --remote origin --bookmark main
```

If your repository requires pull requests before `main`, push to a feature bookmark instead and open a PR as usual.

## What you just proved

- You ran a coding agent locally on your own Codex subscription with zero API keys in the repository.
- Every step executed through a typed, resumable flow recorded in `.flows/`.
- The agent stopped cleanly at the working copy; you verified the diff, ran the tests, and owned the commit.

## Next steps

- Understand why flows plan first and skip unchanged steps on rerun: [How durable flows work](https://smithers.sh/docs/durable-flows/).
- Learn how to edit, pin, and test custom flows in `.smithers/flows/`: [Flows reference](https://smithers.sh/docs/flows/).
- Benchmark your project on Linux with the [Smithers CI quickstart](https://smithers.sh/docs/quickstart/).
