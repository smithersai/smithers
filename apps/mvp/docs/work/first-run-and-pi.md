---
title: First run, saved flows, packs and reading a run from Pi
status: done
area: cli
owner: Claude Opus
updated: 2026-12-27
links:
  - ../../../../packages/smithers/src/Cli.ts
  - ../../../../packages/smithers/src/commands/Try.ts
  - ../../../../packages/smithers/src/commands/Tui.ts
  - ../../../tui/src/run.tsx
---

One command proves something on a developer's machine. From there the person saves a successful run, tries it on a new
input, shares it with a second project, and reads a real run from Pi. This note covers all four parts.

| Part | Command | State |
| --- | --- | --- |
| 1. A passing check with no account | `smthrs try`, `smthrs tui` with no model | implemented |
| 2. Save a successful agent run | `smthrs flow save <run-id> --name <name>` | implemented |
| 3. Let a teammate try it | `smthrs pack list\|inspect\|try\|keep\|share\|remove` | implemented |
| 4. Read a run from Pi | a read-only MCP connection | implemented |

## Rules for every part

- The core comes first, then the command, then a screen. No second engine.
- A command writes to the person's project only after it shows what it will write and they accept.
- A result says exactly what it tested. A scripted exercise is never described as a model's work.
- Nothing here publishes a package, deploys, signs anyone in or edits Pi.

## 1. A passing check with no account

`smthrs try` makes a scratch directory, runs a failing check, applies one fixed edit, runs the same check again in a new
process and removes the directory. It needs Node 22.19 or later and nothing else.

`smthrs tui` with no model opens a setup screen in a terminal. Print mode still exits 1.

## 2. Save and check a run

[Save as flow](../../../../packages/smithers/docs/save-as-flow.md) starts with a completed local run of an unchanged
Markdown flow. Review the variable, files and digest before accepting. The offline test compares the actual task text
for two inputs. A changed expectation must fail. Running the flow starts a new run.

## 3. Pass it on

[Share a flow as a pack](../../../../packages/smithers/docs/packs.md) covers the handoff between projects. Trying renders
the prompt without running it. Keeping binds the project to the reviewed bytes. A second machine checked both fixture
cases, planned a different input and removed the pack.

## 4. Read from Pi

[The Pi exercise](../../../../demos/features/pi-roam-mcp/README.md) uses the Pi client and a local changelog check.
The read-only profile lists runs and returns one handoff. Checks cover reconnecting, refusing actions, and noticing
a changed revision. The graphical Roam client was outside this test.

## Not measured here

Time to first success with new users, repeat use and live model quality need separate evidence.
