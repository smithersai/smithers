---
title: "Move a run to another machine"
description: "Export a project's unfinished runs, import them in a checkout on a second machine, and finish them there without repeating the steps that already ran."
---

A run that stopped on one machine can finish on another. The second machine
replays every step that finished from its recorded result, and runs only what is
left.

```bash
# On the first machine, once no process drives the run
smthrs runs export ./runs-export
smthrs runs cancel <run-id>
smthrs runs show <run-id>

# On the second machine, in a clean checkout of the same commit
smthrs runs import ./runs-export
# Check the original worker is stopped and reconcile unfinished writes first.
smthrs runs resume <run-id>
```

`runs export` writes one directory. It holds a consistent copy of both
databases, the stored outputs, and the flow code each run started on. Copy the
directory with any tool. It can hold prompts, outputs and file contents, so
treat it like the project's `.flows/`.

## Before you resume

**Resume each run on one machine only.** The export is a copy, and the first
machine still has its own. Request cancellation on the first machine after
export. If its worker died, the command can succeed while `runs show` still
says `running`. Keep the first checkout offline and disable automatic retries.
If you cannot rule out another worker taking over there, stop before resuming
on the second machine.

**Check unfinished writes at their destination.** A step that was interrupted
may have written before it stopped. Resume runs that step again, as it does on
one machine. A step declared `irreversible` with no idempotency key is not run
again: the resume fails with "This action may have completed". Moving a run does
not change either rule.

## What the commands refuse

| Code           | Meaning                                                                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `run_active`   | A process still drives or hosts the named run. Two machines would finish it. Wait for it to settle or stop the process first. |
| `runs_missing` | The project has no recorded runs.                                                                                             |
| `runs_changed` | A worker committed changes during the copy. Wait for work to settle and export again.                                         |
| `not_empty`    | The export directory already holds files.                                                                                     |
| `runs_exist`   | The importing checkout already has runs. An import never merges two histories.                                                |
| `not_an_export` | The directory is not a complete export.                                                                                      |
| `store_shared` | The project keeps its runs in PostgreSQL. Point the second machine at the same database instead.                              |

An import checks every file against a digest before it uses it. A refused export
or import leaves the project as it was.

The export carries the flow code each run was approved with, and `runs resume`
runs that code even if the second checkout's copy differs. Installed packages are
not in the export. If the project's lockfile differs, the resume refuses with
`CodeDrift`: see [Pinned execution source](./pinned-execution-source.md).

## Why not copy `.flows/`

A copied `.flows/` can work, and it fails in ways that are hard to see:

- The newest history is in the `-wal` files beside each database. Without them
  the run is missing on the second machine, and nothing reports it.
- Nothing stops you from copying a run that a process still drives.
- A run that waits for a person records the process that hosts it. The second
  machine cannot tell whether that process is alive, so it hands every resume to
  it and the run stays parked.

## See also

- [Diagnose a run](./diagnose-a-run.md): read why a run stopped.
- [Reuse a recorded result](../../flows/flow/docs/guides/reuse-a-recorded-result.md):
  what a resume repeats.
- [Back up and restore the store](../../flows/engine-store/docs/guides/back-up-and-restore.md):
  the operations a host composes itself.
