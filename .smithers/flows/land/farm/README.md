# Agent test farm

These are the versioned sources for `~/.smithers-lead/scratchpad-mirror/`.
Install atomically with:

```sh
node .smithers/flows/land/farm/install.mjs
```

Private `farm-config.json` beside the installed client contains `miniHost`
(an SSH alias). The installer preserves it and every live reservation, and
removes the retired Latitude client: those hosts are decommissioned and nothing
may connect to them. No deployment address or credential belongs in this
directory. `MINI_RUN_HOST` can supply the same setting explicitly. The Mac needs Node, Python, SSH and
rsync; tests additionally need jj, Bash, diff3 and ShellCheck. No install runs
on the Mac. The client uploads its server helper only after reserving a slot.
It never uploads the credentials and private data named in
`credentials.filter` (`.env*`, `.npmrc`, `.ssh/`, keys, Terraform state, `/data/`),
and each sync deletes any copy an older client left in the slot.

```sh
MINI_RUN_SRC=$PWD ~/.smithers-lead/scratchpad-mirror/mini-run apps/mvp -- pnpm exec vitest run --coverage.enabled=false db/Database.test.ts
```

Run targeted tests while iterating. The client passes the actual command's exit
code. It does not turn a failed test into a successful receipt. Coverage remains
an explicit full-suite gate, with its thresholds unchanged.

Admission defaults to 120 seconds, execution to 2400 seconds; use
`MINI_RUN_WAIT_SECONDS` and `MINI_RUN_TIMEOUT_SECONDS` for an intentional larger
budget. Timeout exits identify capacity, transfer, services or execution. A
stale/ownerless/live reservation is reported, never stolen. Independent SSH
connections avoid a shared multiplex socket wedging all clients. The mini uses
four slots, one e2e reservation and two Vitest workers per command.

Disk admission requires at least 20 GiB free and at most 95% use, before sync or
installation. An unhealthy host is refused; no global cleanup runs. A host
operator must identify disk ownership and capacity. Do not run Podman resets,
prune shared stores or kill unknown processes to make a test pass.

The mini stops only process groups recorded by its invocation and removes its
temporary directory on exit. It checks old process groups before reuse
and retains a reservation if cleanup is incomplete. Automatic artifact downloads
are off to protect Mac disk. `MINI_RUN_ARTIFACTS=1` requests test results/media;
otherwise the output says which remote slot keeps artifacts until reuse.
Combined unit/e2e commands share the slot database and Electric: the helper passes
`TEST_ELECTRIC_PORT` alongside `ELECTRIC_URL` so local-only test fixtures select
the slot endpoint too. `apps/mvp/db/TestEndpoints.test.ts` checks this selection
in the actual command environment.

Source workspaces and dependencies remain separate from these bounded remote
slots. No automatic cache pruning runs on the Mac.

Checks:

```sh
node --test .smithers/flows/land/farm/farm.test.mjs
shellcheck -S warning .smithers/flows/land/farm/{mini-run,mini-remote.sh,health.sh}
```

The tiny remote protocol regression can run independently of occupied app slots:
set `DEVX_MINI_TEST_HOST` to your private SSH alias and run
`node --test .smithers/flows/land/farm/mini-live.test.mjs`. It creates a zero-dependency
fixture under its own temporary mirror, checks real execution/failure/cancellation,
and deletes only that fixture. Full app suites continue to use the reserved clients.
