---
title: Review a change
description: Distinguish a command that exited successfully from a check that still covers the current files.
---

Smithers Agent keeps the conversation, edits and commands together.
Try a second change on the Smithers Agent homepage
without a provider or a repository. The example uses preset edits and runs
the checks in your browser.

## Start a workspace session

These examples use `@smthrs/cli` 1.0.0-rc.31 and Node 26.15.1.
Install the CLI and its Effect peer together.

```sh
npm install --global @smthrs/cli@1.0.0-rc.31 effect@4.1.1
```

With a model configured, run these from the project directory to start a
session, pick one to resume, or print the latest change record.

```sh
smthrs code . --plugin workspace
smthrs code . --plugin workspace --resume
smthrs code . --record
```

Both interactive commands opt into file and shell tools with
`--plugin workspace` and default to `--approve ask`. `--record` only reads,
so it takes no plugin. From a source checkout with dependencies installed, use
`pnpm exec smthrs code` in place of `smthrs code`.

Start with a concrete request such as “Reproduce the empty CSV field bug,
then fix the parser and run the same test again.” Review each proposed edit
and command. An allowed command runs with your local permissions. The approval
prompt does not confine the command to the files it names.

Open Summary with Ctrl+S to inspect work. Ctrl+O shows the program behind a turn.
Ask for a second case, such as escaped quotes. Check which commands ran after
the last edit. Use `--record` to read the latest saved session as JSON without
starting the agent. Its exit status tells you whether inspection succeeded.
A recorded exit of zero describes a past command. The shell may read other
inputs and settings, so that exit alone never verifies the current checkout.
Keep records local unless you've reviewed their file and command details.

## Check known inputs in an application

When you control a check and can identify **all** of its inputs, use the same
[SDK](../api.md#changerecord) to decide whether a result still applies.
The example below uses short identities for illustration. In production,
use immutable content digests from the host that executed the check.

```ts
import { ChangeRecord } from "@smthrs/agent"

const initial = {
  implementation: "parser-tests-v1",
  environment: "runner-v1",
  inputs: { parser: "v1", tests: "empty-field" }
}
const attempt = { started: initial, finished: initial, exitCode: 0 }
const current = { ...initial, inputs: { ...initial.inputs, tests: "empty-field-and-quotes" } }

const review = ChangeRecord.assess([
  { name: "parser", attempt, current },
  { name: "full suite" }
])
// review.verified === false
// review.checks[0].status === "stale"
// review.checks[1].status === "not-run"
```

Capture independent snapshots before and after the command. Keep the most
recent attempt even when it failed or stopped. Include test definitions,
arguments, toolchain and relevant environment, using opaque identifiers
instead of secrets. If inputs are incomplete, omit the identity. Use
`reused: true` only on a success that the host actually reused.

The decision is read-only. For an unknown outcome, inspect the effects before
deciding whether to retry. To build a typed agent that executes work, see
[Embed a coding agent](./coding-agent.md).

To see which checks actually run, try the
[offline example](https://github.com/smithersai/smithers/tree/main/packages/smithers/agent/examples#check-evidence).
It checks two JSON files, restarts with the same local database, then checks
again after one file changes. Watch the count of executed checks go from two
to zero to one. This works because each check depends only on its own file
and a known validation rule.
