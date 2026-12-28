---
title: Start a coding session and save its instructions as a flow
status: done
area: terminal
owner: codex-pi-next
updated: 2026-12-27
links: [../features/terminal-flows.md, ../decisions/terminal-flow-drafts.md]
---

Start in a project with `smthrs`. Choose `/save-flow` after a successful
turn. The person reviews the proposed Markdown and fixture, chooses the
access and saves the files. Older messages without known authorship need
an explicit selection.

Two temporary Jujutsu workspaces each started with two failing addition
checks. A chat edit fixed the first file. The saved flow then requested
write access and fixed the second file on a new input. Both checks passed
in both projects. The terminals, edits and checks were real. Local scripts
supplied the model responses, evaluation and sign-in behavior.

A plain folder supported the chat repair but the flow could not snapshot
its edit. The terminal now explains that requirement before the run.
