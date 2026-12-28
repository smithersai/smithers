---
title: "Share a flow as a pack"
description: "Try a teammate's Markdown flow without keeping it, keep it pinned to the bytes you reviewed, share your own, and undo either."
---

A pack is one local JSON file that holds Markdown flows, their JSON fixtures and a manifest. A teammate can read it, render its prompt on their own input, and keep it only after accepting its digest.

`smthrs pack` is not in the published CLI yet. Install a [source checkout](https://github.com/smithersai/smithers/blob/main/CONTRIBUTING.md) and its dependencies, then run these commands in your own project with `node /path/to/smithers/packages/smithers/bin/smithers.mjs` in place of `smthrs`.

```text
your project                        teammate's project
pack share triage                   pack inspect   read it, write nothing
      |                             pack try       render it, write nothing
      v                             pack keep      write .smithers/packs/triage/
triage.pack.json  ---- a file --->  pack remove    delete it again
```

To make a pack from a completed run, [save the run as a flow](./save-as-flow.md) first.

## Try a built-in pack

```bash
smthrs pack list
smthrs pack try explain-failure
smthrs pack try explain-failure --data '{"args":"FAIL test/login.test.js: expected 200, received 500"}'
```

`explain-failure` and `release-notes` ship with the CLI and request no capabilities. `pack try` prints the prompt a run would send, using the pack's example or your `--data`. It calls no model and leaves the project unchanged.

## Share a flow

Start from a Markdown flow in `.smithers/flows/triage/flow.mdx`. [`flow save`](./reference/cli/README.md#first-run-saved-flows-and-packs) writes one from a completed run, or write it yourself:

```md
---
description: Triage one bug report
capabilities: []
---
Triage the report at the end of this message. Name the likely area and the next check.
```

Add an example input in `.smithers/flows/triage/fixtures/example.json`:

```json
{ "input": { "args": "The page is blank" } }
```

Write the pack file:

```bash
smthrs pack share triage --output triage.pack.json
```

`pack share` writes that one new file and sends nothing. Give your teammate the file, and the printed digest by another route. Repeat `--with <flow>` to include more flows. `--name` and `--pack-version` set the manifest's name and version.

It refuses, and writes nothing, when:

- the flow declares no `capabilities`, or asks for all of them with `*`
- the text looks like a credential or names your home or project directory
- the flow is a `flow.ts` or `flow.vibe` module, or is reached through a link
- the output file already exists

Files other than `flow.mdx` and `fixtures/*.json` are left out and named in the result. The credential check matches known shapes, so read the file before you send it.

## Try and keep a teammate's pack

From the second project:

```bash
smthrs pack inspect triage.pack.json
smthrs pack try triage.pack.json --data '{"args":"Login fails on Safari"}'
git status --short
```

After `inspect` and `try`, `git status` lists nothing new except `triage.pack.json`, if you saved it there. Nothing was added under `.smithers/packs/`.

To keep the pack, review the flows, requested capabilities, files and digest that `pack keep` prints, then answer its question:

```bash
smthrs pack keep triage.pack.json
```

Without a terminal, name the digest you reviewed. Any other bytes are refused:

```bash
smthrs pack keep triage.pack.json --digest <digest>
```

The flow is now in this project. Each run is planned and approved like any other:

```bash
smthrs flow show triage
smthrs flow plan triage --data '{"args":"Login fails on Safari"}'
```

The files, manifest and pin live in `.smithers/packs/triage/`. Commit that directory to share the kept pack with the project.

## Undo it

```bash
smthrs pack remove triage
```

This deletes `.smithers/packs/triage/`, and the pack directories if they are now empty. It does not touch past runs or `.smithers/flows/`.

Each time Smithers loads a kept pack, it measures the files against the pin. If one was edited, added or removed, the pack's flows stop loading and `pack list` marks it `modified` with the reason. `pack remove` then refuses, so your edit is never deleted for you. Restore the files, or delete the directory yourself.

To replace a kept pack with a newer one, remove it first. `pack keep` never overwrites a pack, and refuses a flow name the project already has.

## What a pack does not do

- **Prove who wrote it.** A digest shows whether the bytes changed. Anyone who edits a pack can record a new digest, so compare it with the one your teammate gave you.
- **Predict an answer.** `pack try` renders a prompt. Only a run shows what a model does with it.
- **Grant authority.** The capabilities are a request. Keeping a pack approves no run.
- **Hold code.** Modules, scripts, dependencies and skill libraries are refused. A pack holds at most 64 files and 1 MiB.
- **Travel by itself.** There is no download, registry or update command.

An agent can list, inspect and try packs. `pack keep` is not an MCP tool and refuses a delegated agent, so a person decides.
