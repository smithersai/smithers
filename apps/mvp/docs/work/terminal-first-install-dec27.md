---
title: Install the terminal and repeat a coding task
status: done
area: terminal
owner: codex-pi-fresh-01a2b9ea
updated: 2026-12-27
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

## Repeat a task

A terminal walkthrough in a Jujutsu project used a scripted model to fix a
file, resume the chat, save two inputs and run the task on a second file.
Both files then passed the arithmetic check. The original conversation and
approvals stay out of the flow. The command tests also check that changing
a reviewed default fails the offline check.
