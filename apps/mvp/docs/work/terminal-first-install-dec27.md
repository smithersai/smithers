---
title: Install the terminal and repeat a coding task
status: done
area: terminal
owner: codex-pi-fresh-01a2b9ea
updated: 2026-12-28
links: [../features/terminal-flows.md, ../decisions/terminal-flow-drafts.md, ../../../../packages/smithers/docs/terminal-install.md]
---

## Start in an empty home

The macOS and Linux installer uses the public CLI pin. On an Apple Silicon
Mac without Node on the test path it installed a private runtime, launched
the terminal, explained how to connect a model, and uninstalled cleanly.
The published CLI still needs a provider tool or an exported key.

## Continue in the same terminal

In the source build, a person can try a practice repair or enter a key for
one session. Terminal tests cover a rejected key, a first edit and running a
saved Markdown flow on the same key. They use a local provider fixture.
The flow host gives project modules only the normal environment's resolver.

A person can also open the terminal with no model. Shell commands, files
and saved conversations work, a message stays in the composer, and
`/connect` returns to the menu and continues the same conversation.

`smthrs doctor` reads Codex and Claude Code logins, key files and an account
pool as well as keys. When nothing is connected, it suggests `smthrs tui`.

## Download less

The installer leaves out the Claude Code copy that the Claude Agent SDK
brings, because Smithers starts the one on `PATH`. For the macOS arm64
packages of 1.0.0-rc.29, resolved and measured on Linux, that takes the
download from 458 MB to 307 MB and the installed packages from 1,105 MB to
788 MB. The installer also names `jj`
when it is missing, since flows that edit files need it.

## Repeat a task

A terminal walkthrough in a Jujutsu project used a scripted model to fix a
file, resume the chat, save two inputs and run the task on a second file.
Both files then passed the arithmetic check. The original conversation and
approvals stay out of the flow. The command tests also check that changing
a reviewed default fails the offline check.
