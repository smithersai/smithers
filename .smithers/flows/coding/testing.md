# Coding backpressure targets

`.smithers/flows/PACKAGE.ts` declares the coding tests. Start with the
type checks and run the longer acceptance suites asynchronously.

| Label                               | Scope                                                                                             | Runtime / budget                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `//.smithers/flows:codingPolicy`    | Host configuration/seat contracts, test-inventory coverage, missing-native-tool refusal           | Node, existing 10 minute test budget |
| `//.smithers/flows:coding`          | Linear coding policy with real JJ and SQLite, scripted implementations/checks                     | Node, 10 minutes                     |
| `//.smithers/flows:codingRuntime`   | Real QuickJS authority refusal and explicit operator configuration/startup                        | Node, 10 minutes                     |
| `//.smithers/flows:codingConfigBun` | Operator configuration/startup using injected Bun services                                        | Bun, 10 minutes                      |
| `//.smithers/flows:codingNative`    | Existing native ports, atoms, checks, planning/wiki, correction, POC and configured host fixtures | Node, 45 minutes                     |
| `//.smithers/flows:codingNativeBun` | The fixtures that select the Bun platform/runtime, including the complete request host            | Bun, 45 minutes                      |
| `//.smithers/flows:codingBundle`    | Existing deployment bundler acceptance for manual plans and prompt requests                       | Node, 45 minutes                     |
| `//.smithers/flows:codingBundleBun` | The same two bundled host acceptance cases                                                        | Bun, 45 minutes                      |

The native and bundle labels are slow gates. Their private launcher runs one
existing test file at a time, with a 25 minute child limit in addition to each
fixture's own timeout. The enclosing existing `Shell.Test` also bounds the entire
gate. Each native target declares both jj and the exporter as host tools.
Its receipt records the exporter SHA256 and jj version. The native and
bundle gates run uncached.

`//.smithers/flows:codingPolicy` and `//.smithers/flows:codingRuntime` declare `cache: true`. Their
inputs are every Smithers package source, the flows sources and scripts, the
lockfile, and the checked-in project configuration and pages the fixtures read.
A fixture that starts reading another file must declare it, or a rebase can
replay a verdict that file would have changed.

Native gates require a POSIX host with JJ and the packaged Rust helper. The
launcher looks for `SMITHERS_WORKSPACE_JJ_EXPORT_BINARY` first, then
`smithers-jj-export` on `PATH`. Missing tools refuse the gate
before a test can report a skip.

For a direct local acceptance run, existing fixture variables may point at
explicit artifacts instead:

```sh
SMITHERS_WORKSPACE_JJ_EXPORT_BINARY=/path/to/smithers-jj-export \
node .smithers/flows/test/coding-native-gate.mjs source
```

Use `bun` for the Bun source matrix, or replace `source` with `bundle` for the
deployable artifact matrix. Atom and correction standalone fixtures currently
hardwire NodeRuntime and run in the Node matrix. The Bun request-host fixture
exercises the production atom/correction composition through Bun injection.
The standalone fixtures provide Node evidence.

For bounded launcher acceptance, append an existing source fixture name, for
example `node .smithers/flows/test/coding-native-gate.mjs source coding-native.test.ts`.
The declared graph gates omit this selector and run the complete relevant list.
An unlisted name or a Node-only fixture selected under Bun refuses before tools
start. A selected run is evidence only for that fixture, never a full gate pass.

The graph declares recipe source, workflow Markdown, test launchers and dependency
configuration as inputs. Existing source-only `Filegroup` dependencies use each
Smithers package's own `cwd` and cover its `src/**`, package manifest and TypeScript
configuration, including control and gateway packages. They preserve package
boundaries and do not trigger package builds. The private directory inventory is
checked against the existing pnpm workspace membership reader. The
`pnpmWorkspace` input tracks member manifests and export maps.

The ordinary runtime checks that the moved-off-agent driver refuses missing or
malformed commands before launch. The two installed guest cases belong to the
uncached native runners. A run outside the registered guest skips those cases
and cannot establish installed dispatch evidence.

The coverage regression refuses a newly added `coding*.test.ts` file that is absent
from both ordinary and native gates. The recipe adds labels and a private launcher,
with no new target type, execution service, database or public library API.
