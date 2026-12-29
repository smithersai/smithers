---
"smithers-ci": patch
---

The workflow `apply` writes installs Java, .NET, Ruby, uv, Poetry, sbt, Gradle, Terraform, Flutter, Buf and R with the
repository's own setup action. It wrote a comment before, so a job that asked for Java 21 ran with the runner's default.
A tool whose jobs give its setup action different inputs is named in the notes and not installed.

More setup steps are read:

- `shivammathur/setup-php`: a series such as `8.x`, and literal `extensions`, `ini-values`, `ini-file`, `coverage` and
  `tools`.
- `erlef/setup-beam`: a series such as `27.x`, `version-type`, `rebar3-version` and `gleam-version`.
- Both also take a version nested in the matrix, such as `matrix.pair.otp`, and run with the literal variables of their
  workflow, job and step. A job with `MIX_ENV` or `timeout-minutes` was left out before.
- `sbt/setup-sbt`, and a `go.mod` in a subdirectory for `actions/setup-go` v4 to v6.

A job past `step-security/harden-runner` with `egress-policy: audit` is kept.

A job with a `background`, `wait`, `wait-all`, `cancel` or `parallel` step is left in its workflow. A `background` step
was replayed as one that must end before the next starts. A called workflow keeps the jobs that do not read an input
known only at run time. When no job runs for a change, the message names the `package.json` scripts a `ci` script could
run.

In the inventory, `with` and `env` hold a toolchain's literal setup inputs and variables, and `setup` its carried action.
They replace `phpComposer` and `phpCoverageNone`.
