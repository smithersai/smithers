---
title: "Output and exit codes"
description: "What the CLI writes to stdout and stderr, the rules that make a rendering deterministic and safe, and the six process statuses a script can branch on."
sidebar:
  order: 4
---

The CLI writes one document to stdout and everything else to stderr, so a
`--json` reader never finds a diagnostic inside its document. The status the
process exits on comes from the document, not from the renderer.

This includes `eval run --format json`: durable engine logs go to stderr,
and `--silent` suppresses those logs. Stdout contains only the result document.

## The two renderings

`Output.Format` has two values, and every handler produces both from one value:

- `human` indents two spaces per level. It is the default.
- `json` is the same document with no whitespace, selected by `--json`.

Object members are ordered by UTF-16 code unit in both, so a rendering is
byte-stable across runs and machines.

`Output` renders the short forms kept from earlier versions, such as
`smthrs ps`. Commands such as `smthrs runs list` print `--json` with two-space
indentation and can add a `cta` member that suggests the next command. Read
either with a JSON parser, not by line.

## What a rendering accepts

`Output` snapshots the value before writing it, and the snapshot admits inert
plain data only. It refuses, with a stable code and the path of the first
refusing member:

| Code | Refused because |
| --- | --- |
| `proxy`, `callable`, `accessor`, `to_json` | The value is executable. Rendering it would run caller-controlled code. |
| `cycle` | The value already appears at an earlier path. |
| `depth_limit` | The document nests deeper than 128 levels. |
| `member_limit` | The document holds more than 10,000 data members. |
| `byte_limit` | The rendered document exceeds 4 MiB of UTF-8. |
| `unsupported` | A class instance, a symbol-named member, a sparse array, or a non-enumerable member. |
| `unreadable` | The value could not be inspected without executing it. |

Special values are normalized rather than dropped: `undefined` renders as
`[Undefined]`, `NaN` and the infinities render as `[NaN]`, `[Infinity]`, and
`[-Infinity]`, negative zero renders as `-0`, a bigint renders with its `n`
suffix, and a `Redacted` value renders as `<redacted>`. An object member whose
value is `undefined` is left out, as `JSON.stringify` does.

Exceeding a bound fails with a typed `RenderingError` before any output is
written, so a caller never reads a truncated document.

## Where the exit status comes from

`Output.exitCode` decides the status from the value itself, and only a value
that validates as a complete control receipt can set a nonzero one. An object
that merely has receipt-shaped member names returns 0.

Values that are not receipts, such as stored memory or a provider's own
document, are wrapped in `Output.renderValue` first. A wrapped value always
exits 0, so a caller-controlled `_tag` cannot imitate a receipt and change the
status of the command that printed it.

## The status vocabulary

| Code | Meaning |
| --- | --- |
| `0` | The command did what it was asked. |
| `1` | The command failed, or the run it reports settled `failed`. |
| `2` | An argument was refused, such as an approval payload with a missing key. The message names it. |
| `3` | The run is parked at `waiting-approval`. Decide it with `smthrs approvals approve` or `smthrs approvals deny`. |
| `130` | The run was cancelled, or the process received `SIGINT`. |
| `143` | The process received `SIGTERM`. |

Codes 3, 130, and 143 report a run outcome rather than a failure of the
command, and are decided from the control receipt alone. The receipt kinds map
this way: `Parked` is 3, `Terminal` with status `cancelled` is 130, `Terminal`
with status `failed` is 1, `Conflict` is 1, and everything else is 0.

`CliError.exitCode` decides the other two: a `UsageError` exits 2, and an
`UnsupportedError`, a `ResourceLimitError`, or a `RenderingError` exits 1. An
unknown flag, a missing argument, or a value of the wrong type exits 1 with the
code `UNKNOWN` or `VALIDATION_ERROR`. The short forms exit 2 for those.

## What a failure looks like

A failure is a document on stdout with a `code` and a `message`, so check the
exit status before you read stdout as a result:

```bash
smthrs runs show run-42 --json
```

```json
{
  "code": "run_not_found",
  "message": "Unknown run run-42"
}
```

Two kinds of command write their failure to stderr instead, as one line, and
leave stdout empty:

- A removed command, such as `smthrs gateway status`, names its replacement.
- A short form, such as `smthrs cancel run-42 --json`, names the failure's class
  and then its sentence. A control failure without a sentence lists its fields,
  contract code first: `ClaimLost: claim_lost runId=run-42`.

A short form given a flag it does not know prints its help on stdout.

Logs never reach stdout. The runtime's own cause reporting is turned off,
so a timestamped stack never lands on top of the document a script is reading.
Every built-in logger is redirected to stderr, and every log line passes
through the same redaction rules `@smthrs/journal` applies on its write path,
so a credential handed to `Effect.logInfo` reaches neither the terminal nor
`.flows/logs/<run-id>.log`.

## Resource bounds on reads

A finite history read retains at most 50,000 events and 16 MiB, with a 1 MiB
cap on any single event. `runs logs --follow` applies the per-event cap without
retaining prior events. Crossing a bound returns a typed `ResourceLimitError`
naming the operation and the subject, rather than partial output.

The MCP server narrows the same bounds: 10,000 events and 1 MiB for one history
result, and 4 MiB for any request or response frame.

## The terminal rendering

`Output` is the document path. `Ui` is the other one: the interactive rendering
`smthrs doctor` and `smthrs suggest` print through, with clack symbols and
spinners on a terminal and a plain-line fallback everywhere else.
`Ui.isInteractive` is the decision. It is false when either stream is not a
terminal, when `TERM` is `dumb`, in CI (`CI`, `GITHUB_ACTIONS` and similar
variables, unless set to `false` or `0`), when `SMITHERS_AUDIENCE` is `agent`,
and under a coding agent such as Claude Code or Codex unless
`SMITHERS_AUDIENCE` is `human`. Under `--json` a verb prints its document through `Output` and does not
call the terminal renderer at all. See
[Embed the command tree](../guides/embed-the-command-tree.md) for driving the
terminal renderer from your own program.

Plain terminal output strips supplied VT sequences, remaining control characters
and Unicode format characters, including in streamed suggestion labels. Newlines
and tabs survive, and CRLF becomes a newline. Interrupting a scan stops subsequent
repository checks and output. An already-aborted suggestion stream reads no items;
a result arriving after cancellation is discarded. Cancelling a follow-up
confirmation ends the command with status 130;
its outcome retains changes already written.

Interactive prompts receive the Effect cancellation signal so interruption
releases their input listeners and terminal state. Stream consumers close their
source after label or output failure, with the same bounded cleanup window as
an aborted scan.

Detached admission scanning reads at most 64 KiB at a time, retains at most
4 KiB of an incomplete line, and refuses more than 1024 distinct admission
candidates. Refusal is a failed launch, never an admission receipt. Process
cleanup returns an Effect; its polling and escalation use Effect's clock and
deadlines. It records `cli.detached.terminate`, a content-free debug settlement
with `contained`, and `smithers.cli.detached.terminations`.
