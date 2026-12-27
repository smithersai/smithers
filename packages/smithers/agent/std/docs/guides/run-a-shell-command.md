---
title: "Run a shell command"
description: "Send a command line or a script that needs no quoting, route it into a container, declare a hermetic envelope, and read the exit code, the bounded output, and the invalid-probe flag."
sidebar:
  order: 4
---

`bash` runs one command. It takes two shapes, and the difference is where the
payload is parsed.

## A command line

```ts
import { Bash } from "@smthrs/std"

const result = Bash.run({
  mode: "unhermetic",
  command: "pnpm vitest run src/widen.test.ts",
  cwd: "/workspace",
  timeoutMs: 120_000
})
```

The line goes to the platform shell exactly as written, and it carries its own
arguments.

## A script, delivered as data

```ts
const result = Bash.run({
  mode: "unhermetic",
  interpreter: "python3",
  script: "import sys\nprint(sys.argv[1:])\n",
  args: ["alpha", "beta"],
  cwd: "/workspace"
})
```

`script` is program text delivered to the interpreter on standard input. Nothing
quotes it, escapes it, or terminates it with a heredoc marker, so the class of
failure that eats a quote out of
`docker exec c bash -lc '...python - <<EOF...'` cannot happen. `args` reach the
script as arguments rather than as interpolated text.

`interpreter` defaults to `bash`. `bash`, `zsh`, `sh`, and `dash` are told to
read the program with `-s --`; `python`, `python3`, `node`, `ruby`, and `perl`
with `-`. Every other interpreter is refused, including a path such as
`/usr/bin/python3` and a versioned name such as `python3.11`.

Eight input combinations are refused with `invalid_input`, each naming the fix:
`command` with `script`, neither of the two, `script` with `stdin`, `command`
with `args`, `command` with `interpreter`, a hermetic containerised call, a
hermetic `script` whose interpreter is not a shell, and a `script` whose
interpreter is not one of the nine above.

## Declare the environment

Host commands inherit a bootstrap allowlist, not the whole Smithers process
environment: `PATH`, `HOME`, `USER`, `LANG`, every `LC_*` locale variable,
`TERM`, `TMPDIR`, and `SHELL`. Add a variable to `env` when the command needs
it. Caller-declared names are applied last, including credential-shaped names,
so declaring one is an explicit decision to make its value readable by the
command. Undeclared provider keys and tokens are withheld.

Containerised commands receive the `env` entries through the container
transport; their remaining environment belongs to the container image. The
Docker and Podman transport supplies each value to the host child as
`SMITHERS_CONTAINER_ENV_KEY`, passes `-e SMITHERS_CONTAINER_ENV_KEY`, and renames
it to `KEY` inside the container with `sh -c`, so the container needs `sh`. A
requested `PATH` or `LD_PRELOAD` therefore never configures the host `docker`
process. An `env` name that is not a POSIX shell name is `invalid_input`. Timeout errors show the logical command without
container transport arguments.

## Route it into a container

```ts
const result = Bash.run({
  mode: "unhermetic",
  container: "testbed",
  command: "python -m pytest tests/test_admin.py",
  cwd: "/testbed"
})
```

`container` names a container the host knows how to reach, and the `Container`
service turns the request into the argv the host spawns. `Container.layerCommand`
builds the `docker exec` form, which `podman` shares.

The native CLI refuses named-container execution with `provider_unavailable`.
An existing Docker daemon is outside its OS sandbox. Isolated providers are
tracked in [#1790](https://github.com/smithersai/smithers/issues/1790).

A host sealed to one container is the exception. `SMITHERS_BASH_CONTAINER` names
the container, and `bash` and `test` then run in it through the `docker` CLI.
A call that names no container runs in that container too, in
`SMITHERS_TEST_CWD` when it names no `cwd`, so a cell writes
`ctx.call("bash", { command })` and nothing can run on the host by omission.
A call that names any other container fails with `outside_container`. The file flows (`read`, `edit`, `apply_patch`, `grep` and
the rest) act on the container's files through the same transport, resolving a
relative path under `SMITHERS_TEST_CWD`, and `grep` and `glob` answer through
`RemoteSearch`. The transport process runs outside the OS sandbox, which
denies the daemon's socket, and receives the host's `DOCKER_HOST`,
`DOCKER_CONTEXT`, `DOCKER_CONFIG`, `DOCKER_TLS_VERIFY`, and `DOCKER_CERT_PATH`,
so it reaches a rootless daemon.

The transport always goes through a login shell, because the images an agent
meets activate the project's interpreter from `/etc/profile.d`. A program
spawned directly by `docker exec` gets a different Python from the one that owns
the repository's dependencies.

A host that binds no transport refuses the call with `provider_unavailable` and
a message telling the caller to drop the `container` field. That is the honest
answer: this host has no container route.

## Declare a hermetic envelope

`mode: "hermetic"` requires explicit `reads` and `writes`, and the handler
checks the command's explicit path tokens against them before spawning:

```ts
const result = Bash.run({
  mode: "hermetic",
  command: "cp /workspace/src/a.ts /workspace/build/a.ts",
  reads: ["/workspace/src/**"],
  writes: ["/workspace/build/**"]
})
```

A token outside the declaration fails with `outside_declared_reads` or
`outside_declared_writes` before anything runs, and the narrowed envelope names
only the declared paths, so a scheduler can run the call beside work that
touches other paths. The tier stays `irreversible`: a lexical pre-check does not
make a shell command undoable.

Read [Hermetic mode is a pre-check, not a sandbox](../concepts/effects-and-capabilities.md#hermetic-mode-is-a-pre-check-not-a-sandbox)
before you rely on this. The check is lexical: it bounds what the caller
declared it would do, not what the process can do.

## Confine approved commands

The CLI and native flow hosts use bubblewrap on Linux and seatbelt on macOS.
Approval to start a command does not open filesystem writes or networking.
The host derives those permissions from its effective grants, including the
current capability ceiling. A missing sandbox refuses the command.

Matching `fs:read:/workspace/build/**`, `fs:write:/workspace/build`, and
`fs:write:/workspace/build/**` grants open the `build` tree for writing.
The directory entry needs its own write authority. Literal writes,
complex globs, and permissions narrowed by a deny stay closed when the native
mechanism cannot represent them safely. Egress opens only with unrestricted
`net:get`, `net:post`, and `net:private` grants. Host-specific network grants
keep networking closed. Host Unix sockets stay closed with open IP networking,
except the fixed macOS system DNS resolver endpoint. Commands also receive private temporary storage.

`NodeHost` and `BunHost` supply confinement. A custom native host provides
[`ProcessConfinement.layer()`](/api/platform-node#processconfinement) to the
kernel spawner. A missing confinement service refuses execution.
`mode: "hermetic"` continues to check declarations before execution; it does
not grant additional OS access.

## Read the result

A non-zero exit code is an ordinary value, not a failure. Only a timeout, a
spawn failure, a permission refusal, and the hermetic pre-check use the error
channel.

| Field                                      | Meaning                                             |
| ------------------------------------------ | --------------------------------------------------- |
| `exitCode`                                 | The command's exit code.                            |
| `stdout`, `stderr`                         | The captured streams; start and end when truncated. |
| `stdoutTruncated`, `stderrTruncated`       | Whether that stream is a fragment.                  |
| `stdoutDroppedBytes`, `stderrDroppedBytes` | Bytes omitted from the middle.                      |
| `invalidProbe`                             | Reserved; `bash` never sets it.                     |

Each stream is bounded at 30,000 bytes: its first 15,000 and its last 15,000.
A search prints its matches first and a failing command prints its verdict
last, so both survive. One line stands where the middle was:

```text
MARKER-HEAD
xxxxxxxxxxxx
[10025 bytes omitted]
xxxxxxxxxxxx
MARKER-TAIL
```

Never write a truncated stream to a file: it is a fragment, not the content it
came from. `@smthrs/harness` reads the `Truncated` flags to refuse exactly that.

`timeoutMs` defaults to `Bash.DEFAULT_TIMEOUT_MS`, ten minutes.

## A command that runs out of time

A command past `timeoutMs` is stopped and the call fails with `timeout`. The
failure carries what the command printed before it was stopped as `output`:
`stdout`, `stderr`, their `Truncated` flags and `DroppedBytes` counts, cut on
the same terms as a finished command's. A test loop that prints a line per
case and hangs on one still says which cases passed.

```ts
const result = await ctx.call("bash", { command: "pytest -x tests", timeoutMs: 60_000 })
if (result.ok === false && result.error.code === "timeout") {
  console.log(result.error.output.stdout)
}
```

In a container the deadline is enforced inside the container, in the same
transport call: the command, and its process group where the container can
give it one, gets `TERM`, then `KILL` two seconds later. The call still comes
back with everything printed, and with `mutated` when the tree was measured
before the command started and after it stopped. A transport that answers only
when the call ends loses nothing. See
[`TreeFingerprint`](../api.md#treefingerprint) for the tools the container
needs.

## The invalid-probe flag

A non-zero exit is a runner's verdict about the code it ran. It is not a verdict
about the command it was handed. When a command names a test, a file, a module,
an environment, or a program that does not exist, the runner never reaches any
code and still exits non-zero.

On a `test` result, `invalidProbe` names that case, with a `reason` from a closed list
(`unknown-command`, `unknown-test`, `unknown-path`, `unknown-module`,
`unknown-environment`), the `evidence` it rests on, and a `message` stating
what the result does and does not prove.

```ts
if (result.invalidProbe !== undefined) {
  // The exit code is about the command. Fix the names and run it again
  // before drawing any conclusion from it.
}
```

`bash` never sets `invalidProbe`. Exit code 126 or 127 does not prove the
shell refused to launch the command: a launched runner can return either status
after running a check. The
`test` flow asks the attribution judge whether a non-zero exit describes the
code under test or an unresolved name. See
[Run the test suite](./run-the-test-suite.md#who-the-failure-belongs-to).

## The Codex-shaped alternative

`shell_command` is a clone of the Codex CLI tool of the same name, for a model
trained on that shape. It takes `command`, `workdir`, and `timeout_ms`, and it
returns Codex's own rendering:

```ts
import { ShellCommand } from "@smthrs/std"

const result = ShellCommand.run({ command: "ls -la", workdir: "/workspace" })
// result.output: "Exit code: 0\nWall time: 0.1 seconds\nOutput:\n..."
// result.exitCode: 124 when the command timed out
```

The timeout defaults to 10 seconds, not ten minutes, and a timeout is a
successful value with exit code `ShellCommand.TIMEOUT_EXIT_CODE`, whose output
is what the command printed before it was stopped. Output is
shaped to a 10,000-token budget by truncating the middle rather than the head.
Codex's `sandbox_permissions`, `justification`, and `prefix_rule` approval
parameters are deliberately absent: the permission kernel owns sandboxing and
escalation here.

Prefer `bash` for new work. It carries the effect envelope, the container
transport, the script form, and the per-stream truncation fields that
`shell_command` does not.

## Recover from a failed shell command

The separate `shell_command` tool can add one line before its formatted result
when a command fails. It checks for missing executables or files, unsupported
options and empty test searches. The line distinguishes a default working
directory from a supplied one and can include a short relative directory name.
For example, after a test search in `packages/api` returns no files, check the
filter relative to that directory.

The hint uses the request and the captured streams. It runs no extra commands
and does not decide whether a test ran. Check the exit code and original output
before retrying. The `bash` tool keeps its raw stream fields unchanged.
