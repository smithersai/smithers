---
title: "Install the terminal with one command"
description: "Install the Smithers terminal on macOS or Linux without Node, npm, sudo or a checkout. Connect a model, then upgrade, repair or uninstall it."
---

On macOS or Linux, arm64 or x64:

```sh
curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh | sh
```

You need `curl`, `tar`, `gzip`, and `sha256sum` or `shasum`. You don't need Node, npm, `sudo` or a Smithers checkout. To read the script first, open the URL in a browser.

## Install and open this project

From the project directory in a terminal, run the following to open Smithers as soon as installation finishes.

```sh
curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh | sh -s -- start
```

This starts in the directory where you ran the command. It keeps a stricter `SMITHERS_TUI_APPROVE=deny` setting. For scripts or CI, leave off `-s -- start` to install without launching.

## Start it

The installer ends by printing the full path of the command and a line that puts it on your `PATH`. From a project directory:

```sh
~/.smthrs/bin/smthrs
```

| Run | To |
| --- | --- |
| `smthrs` | Start a session |
| `smthrs -c` or `smthrs --continue` | Continue the latest session in this directory |
| `smthrs -r` or `smthrs --resume` | Pick a session |

At a terminal, these run `smthrs tui --approve ask`, which asks before consequential actions. If `SMITHERS_TUI_APPROVE=deny` is set, they run `smthrs tui --approve deny`. In a pipe, in CI or inside a coding agent, `smthrs` alone prints help and the session flags don't start a session.

For one answer with a provider already configured in the shell, run `smthrs -p "Explain math.js"`. You can also use `--print "Explain math.js"` or `--print="Explain math.js"`. This shortcut works in scripts, skips interactive setup and denies edits and shell commands even if the environment allows them. It takes just one prompt. Other commands and shortcuts with extra arguments pass through unchanged.

If you see “Model could not be chosen” with a provider key, specify a model your account can use. For example, with `OPENAI_API_KEY` set in your shell, replace `MODEL_ID` below with an OpenAI model ID. Choose either command. In the second, keep `--approve deny` because the full `tui` command otherwise allows actions by default.

```sh
SMITHERS_TUI_WORKER_SEAT=openai:MODEL_ID smthrs -p "Explain math.js"
smthrs tui --approve deny --model openai:MODEL_ID -p "Explain math.js"
```

If the terminal stops before its first reply with “Worker stopped unexpectedly”, run the installer again. Earlier installs of the same release could use a different version of Effect than the one the terminal was built with. Reinstalling updates the dependencies and keeps your conversations.

## Connect a model

The terminal needs a model. If none is connected, `smthrs`, `smthrs -c` and `smthrs -r` list the sign-ins this machine can run and offer to take an OpenAI or Anthropic API key. Nothing runs until you choose it, and the session you asked for opens in the same terminal.

| To use | Do this |
| --- | --- |
| ChatGPT | [Install Codex](https://developers.openai.com/codex/cli), start `smthrs` and choose the ChatGPT sign-in. It lasts for that session. To keep it, add `export SMITHERS_OPENAI_AUTH=chatgpt` to your shell profile. |
| Claude | [Install Claude Code](https://code.claude.com), start `smthrs` and choose the Claude sign-in. Later sessions use it too. |
| An OpenAI or Anthropic API key | Start `smthrs`, choose the provider, paste the key and press Enter. What you type stays hidden. The key lasts for that session, is not saved, and is billed for each model call. To continue that session later, run `smthrs -c` and enter a key again. |
| Another provider's key | Set the provider's variable in your shell, then start `smthrs`. |

Commands the agent runs can read a key you type at the menu, as they can read one you export. To skip the menu, export the key first. This sets one in bash or zsh without showing it or saving it in your shell history. Run it, paste the key and press Enter:

```sh
read -rs OPENAI_API_KEY && export OPENAI_API_KEY
```

`smthrs tui`, `smthrs tui -c` and other explicit commands don't open the menu. They print what is missing and exit. For every provider, see [Installation](./installation.md#requirements).

## Flows that edit files

Chat needs nothing else. A flow that edits files also needs [Jujutsu](https://jj-vcs.github.io/jj/latest/install-and-setup/) (`jj`), which takes a snapshot before each edit. The installer doesn't install it, and says so when `jj` isn't on your `PATH`.

## What it installs

```text
~/.smthrs/
  bin/smthrs              the command
  cli/<version>.<id>/     @smthrs/cli@1.0.0-rc.29 from registry.npmjs.org
  node/<version>.<id>/    Node 26.15.1 from nodejs.org, when you need it
```

- If your `PATH` has Node 26 (26.4 or later) with npm, the installer uses it. Otherwise it downloads Node and checks its SHA-256 before unpacking it.
- The installer leaves out the copy of Claude Code that the Claude Agent SDK brings, about 300 MB. Smithers uses the Claude Code you install.
- Every npm package comes at the version and hash recorded in [`install-terminal.lock.json`](https://github.com/smithersai/smithers/blob/main/packages/smithers/scripts/install-terminal.lock.json). If that file can't be read, npm picks the newest versions each package allows.
- npm runs with package install scripts turned off. It ignores your npm settings and keeps its cache inside this directory until the install ends.
- The installer doesn't edit your shell profile, install global packages, or replace or delete files it didn't create.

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
| `… needs sha256sum or shasum` | Install one of them. On Linux, `sha256sum` is in the `coreutils` package. |
| `… does not match its published SHA-256` | Run the command again. If it repeats, a proxy may be changing the download. |
| `Node … does not run here` | Install Node 26 (26.4 or later) with npm, then run the command again. Alpine and other musl systems need this. |

## Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/smithersai/smithers/main/packages/smithers/scripts/install-terminal.sh | sh -s -- uninstall
```

This removes the command, the release and the private Node. It keeps your projects, sessions and sign-ins, and any other file you put in the directory. If you added the `PATH` line to your shell profile, delete it yourself.
