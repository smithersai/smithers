### Smithers Agent

At an interactive terminal, run `smthrs` to start coding in the current
directory. Use `smthrs -c` to continue or `smthrs -r` to pick a session.
If no model is available, follow the sign-in menu. After a successful turn,
use [`/save-flow`](https://github.com/smithersai/smithers/blob/main/packages/smithers/docs/save-as-flow.md) to reuse your instructions.
These shortcuts require the source version. Pipes and CI still get help.

`smthrs code [directory]` opens Smithers Agent in the current directory or the
one you name. It asks before consequential calls. Use `-p` to give it a prompt
and print one answer. Print mode denies consequential calls by default.
An explicit `--approve` overrides these defaults. Only interactive sessions
accept `--approve ask`.

```sh
smthrs code
smthrs code ./project -p "Explain the test setup"
smthrs code ./project --continue -p "Now add a test for it"
smthrs code ./project --record
```

`--record` prints the latest session's change record for that directory as
JSON without calling a model. Both commands support the same flags, including
`--environment`. `smthrs tui` keeps its existing approval settings.

### Token budgets

`smthrs tui [directory]` opens the terminal coding agent. `--model provider:model` selects the chat model; `--continue` continues the latest session, `--resume` picks one, and `--print <prompt>` answers once and exits. `--continue --print <prompt>` answers in the latest conversation, from the steps a killed or failed run had taken, and exits 1 when the directory has no conversation or another Smithers process has it open. A print run that uses all of its steps without finishing also exits 1. `--environment <name>` runs the TUI in a saved execution environment.

| Setting | Default | Scope |
| --- | --- | --- |
| `--budget-tokens <n>` or `SMITHERS_TUI_BUDGET_TOKENS` | `200000000` | Each chat turn and worker |
| `--budget-daily-tokens <n>` or `SMITHERS_TUI_BUDGET_DAILY_TOKENS` | `2000000000` | All runs per UTC day on the execution machine |

Each flag wins over its corresponding environment variable. Values are positive whole numbers; `0` or `none` disables a cap. A hit stops new model calls and shows the reached cap. These are runaway-loop tripwires, not a billing limit.
