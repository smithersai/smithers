---
title: "Install the terminal with one command"
description: "Install the Smithers terminal on macOS or Linux without Node, npm, sudo or a checkout. Connect a model, then upgrade, repair or uninstall it."
---

On macOS or Linux, arm64 or x64, run this from your project directory:

```sh
curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh | sh -s -- setup
```

Setup installs Smithers, then asks two questions:

1. **Add it to your `PATH`?** Setup shows the line and the zsh or bash profile it goes in. It adds the line only if you type `y`.
2. **Open Smithers here?** Choose `1` to work on the project with the [workspace plugin](#start-it), `2` to chat without giving the model file or shell access, or `q` to finish.

If your profile is a symbolic link, or you use another shell, setup prints a line to copy instead. It keeps a stricter `SMITHERS_TUI_APPROVE=deny` setting.

You need `curl`, `tar`, `gzip`, and `sha256sum` or `shasum`. You don't need Node, npm, `sudo` or a Smithers checkout. To read the script first, open the URL in a browser.

## Install without questions

In a script, in CI or from a coding agent, leave off `-s -- setup`. This installs Smithers, asks nothing and opens nothing:

```sh
curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh | sh
```

## Install and open a chat

To skip the questions and open a chat as soon as installation finishes, run this in a terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh | sh -s -- start
```

This starts in the directory where you ran the command. It keeps a stricter `SMITHERS_TUI_APPROVE=deny` setting.

## Start it

Without setup, the installer prints the full path of the command and a line that puts it on your `PATH`. From a project directory:

```sh
~/.smthrs/bin/smthrs
```

| Run | To |
| --- | --- |
| `smthrs` | Start a session |
| `smthrs -c` or `smthrs --continue` | Continue the latest session in this directory |
| `smthrs -r` or `smthrs --resume` | Pick a session |

If you have 1.0.0-rc.30, `smthrs code` already works on the project and setup omits chat-only mode. The following plugin choices apply to newer builds.

The default agent runs JavaScript in a sandbox. It can compute an answer from
your prompt without reading files or running commands. For a single answer
use `smthrs -p "Compute 6 * 7"`. In a pipe, in CI or inside a coding agent,
`smthrs` alone prints help.

To work on a project, choose a plugin for that launch.

```sh
smthrs code --plugin workspace
smthrs code --plugin workspace -p "Explain math.js"
smthrs code --plugin supervised
```

The workspace plugin enables project instructions, file access and shell
commands. The supervised plugin also enables coordination, memory and
verification. Both ask before edits and commands interactively and deny
them by default with `--print`. An approval flag alone grants no tools.

If you see “Model could not be chosen”, use a model your account can access.
With `OPENAI_API_KEY` set, replace `MODEL_ID` with an OpenAI model ID.

```sh
smthrs code --plugin workspace --model openai:MODEL_ID -p "Explain math.js"
```

If the terminal stops before its first reply with “Worker stopped unexpectedly”, run the installer again. Reinstalling updates the dependencies and keeps your conversations.

## Connect a model

You can explore the terminal or run `smthrs try` without an account. To ask a model for help, type `/login`. If none is connected, `smthrs`, `smthrs -c` and `smthrs -r` list the sign-ins this machine can run and offer to take an OpenAI or Anthropic API key. Nothing runs until you choose it, and the session you asked for opens in the same terminal.

| To use | Do this |
| --- | --- |
| ChatGPT | [Install Codex](https://developers.openai.com/codex/cli), start `smthrs` and choose the ChatGPT sign-in. It lasts for that session. To keep it, add `export SMITHERS_OPENAI_AUTH=chatgpt` to your shell profile. |
| Claude | [Install Claude Code](https://code.claude.com), start `smthrs` and choose the Claude sign-in. Later sessions use it too. |
| An OpenAI or Anthropic API key | Start `smthrs`, choose the provider, paste the key and press Enter. What you type stays hidden. The key lasts for that session, is not saved, and is billed for each model call. To continue that session later, run `smthrs -c` and enter a key again. |
| Another provider's key | Set the provider's variable in your shell, then start `smthrs`. |

A key you type at the menu stays in memory for that session. Commands can inherit a key you export in your shell. To skip the menu, you can set a key in bash or zsh without displaying it or putting it in shell history.

```sh
read -rs OPENAI_API_KEY && export OPENAI_API_KEY
```

`smthrs code` and `smthrs tui` open the same menu. With `--print`, they print what is missing and exit. For every provider, see [Installation](./installation.md#requirements).

## Flows that edit files

Chat needs nothing else. A flow that edits files also needs [Jujutsu](https://jj-vcs.github.io/jj/latest/install-and-setup/) (`jj`), which takes a snapshot before each edit. The installer doesn't install it, and says so when `jj` isn't on your `PATH`.

## What it installs

```text
~/.smthrs/
  bin/smthrs              the command
  cli/<version>.<id>/     @smthrs/cli@1.0.0-rc.30 from registry.npmjs.org
  node/<version>.<id>/    Node 26.15.1 from nodejs.org, when you need it
```

- If your `PATH` has Node 26 (26.4 or later) with npm, the installer uses it. Otherwise it downloads Node and checks its SHA-256 before unpacking it.
- The installer leaves out the copy of Claude Code that the Claude Agent SDK brings, about 300 MB. Smithers uses the Claude Code you install.
- Every npm package comes at the version and hash recorded in [`install-terminal.lock.json`](https://github.com/smithersai/smithers/blob/main/packages/smithers/scripts/install-terminal.lock.json). If that file can't be read, npm picks the newest versions each package allows.
- npm runs with package install scripts turned off. It ignores your npm settings and keeps its cache inside this directory until the install ends.
- The installer doesn't install global packages, or replace or delete files it didn't create. Only `setup` can edit your shell profile, and only if you type `y`.

To use another directory, set `SMTHRS_INSTALL_DIR` to an absolute path each time you run the installer:

```sh
curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh | SMTHRS_INSTALL_DIR="$HOME/tools/smthrs" sh
```

## Upgrade

Close open sessions, then run the install command again. It installs the release this page names in a new directory, checks that it starts, switches `smthrs` to it and deletes the old one. If the upgrade fails or you stop it, the old release keeps working.

`smthrs update` prints an `npm install -g` command. That makes a separate global install and doesn't change this one.

## Repair

Use this if `smthrs` reports missing files. Close open sessions first. It downloads the release again and switches to the new copy only once that copy starts:

```sh
curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh | sh -s -- repair
```

| Message | What to do |
| --- | --- |
| `Another install, repair or uninstall is using …` | Wait for it. If none is running, one was killed: run the `rmdir` command in the message, then try again. |
| `… holds files this installer did not create` | Set `SMTHRS_INSTALL_DIR` to another directory. |
| `… is a symbolic link` | Remove the link, or set `SMTHRS_INSTALL_DIR` to another directory. |
| `Use setup from an interactive terminal …` | Run setup yourself in a terminal, or leave off `-s -- setup` to install only. |
| `… needs sha256sum or shasum` | Install one of them. On Linux, `sha256sum` is in the `coreutils` package. |
| `… does not match its published SHA-256` | Run the command again. If it repeats, a proxy may be changing the download. |
| `Node … does not run here` | Install Node 26 (26.4 or later) with npm, then run the command again. Alpine and other musl systems need this. |

## Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh | sh -s -- uninstall
```

This removes the command, the release and the private Node. It keeps your projects, sessions and sign-ins, and any other file you put in the directory. If you or setup added the `PATH` line to your shell profile, delete it yourself. Setup marks its line with `# Added by the smthrs installer`.
