# flows

This repository's own project flow directory.

`smthrs flow list` discovers flows by walking `<project>/.smithers/flows/**` for
`flow.ts`, `flow.vibe`, `flow.mdx`, or `SKILL.md`, parsing frontmatter and module metadata without
importing a module or reading a prompt body. Every directory here is a flow
named by its path, so `.smithers/flows/create-flow/scaffold/flow.mdx` is the flow
`create-flow/scaffold`. Run state goes to `.flows/`, never here. A root `flows/`
is never read (mvp.md M-49): flow entries left there load nothing and produce one
`retired_root` diagnostic naming `.smithers/flows/`.

## Factory flow catalog

System flows cover stack operations (including `stack.propose`), merge, members,
settings, secrets, sync, admission, setup, `flow-load`, and the summarizer. A
repository declaration with an exact system name is refused with `reserved_name`
before its module is imported. The packaged system declaration stays available.

`todo`, `learning`, `review`, and repository flows with other names are
overridable. Their catalog names the packaged defaults; the TODO composition is
supplied by T-FLW-11. Every run executes in a branch machine or an ephemeral
background machine. The host supplies the system names to the coding host in
its launch specification and never imports repository flow code. A process
runtime refuses coding hosts with `isolation_required` (fault class `infra`);
the separate process runtime for the packaged model host remains available.

## The authoring bodies

`create-flow`, its stages `create-flow/{clarify,provision,design,scaffold,fix,document}`,
and `create-skill/{clarify,design,scaffold,document}` are Markdown flows: the
prompt is the body, and the frontmatter declares the description and the
capabilities the permission kernel grants. `create-flow` is the entry the app's
`/flow.create` door launches; `packages/rpc/src/FlowAuthoring.ts` names it and
its stages.

Issue and pull request triage, reproduction, and proof-of-concept flows use the
host file tools. Their mentions of test commands are handoffs for a maintainer.

Capability literals are load-bearing. `proc:spawn:*` grants a command;
a resource with a leading space before `*` grants only a command that
starts with a space, and the kernel refuses everything a real body asks for. `pack.test.mjs`
parses every declared literal through the real `Capability.parse` and asserts a
real command line matches.

## Shared notes

`notes/note.ts` retains workspace-confined Markdown reads and atomic writes,
bounded HTTP reads, and date formatting for note authors. Repository wiki and
agent memory remain the maintained sources of truth.

## The 0.x fixture

`migrate-smithers-v1/test/fixtures/smithers-0x-hello/` is the smallest complete
Smithers 0.x project: a JSX workflow, a `.smithers/` pack, agent modules, prompt
bodies, and a `package.json` that scripts 0.x verbs. It is committed test data,
so `fixtures/.gitignore` negates the repository's `.smithers/` rule, and it sits
outside every `pnpm-workspace.yaml` glob so its 0.x dependencies never install.
`pack.test.mjs` runs it through the real migration detector and through the real
CLI, in a copy detached from this repository, so the checks read the fixture and
not the checkout around it.

## Gates

The shared release and wiki model-seat composition in
`release-support/runtime.ts` selects the HTTP adapter at the executable host
boundary. Node owns a replaceable Undici dispatcher; Bun uses Effect's fetch
client through dependency injection and `RequestExecutor.fixed`, because Bun
owns that connection pool. Both transports leave redirects un-followed. The
model, provider routing, authentication and agent actions remain unchanged.
`//.smithers/flows:provider` runs a real local streaming server through both native
executables, including a rebuild and scope closure; it needs Node and Bun on
the test host. These transport checks do not establish a live provider result.

```sh
node --test .smithers/flows/pack.test.mjs      # registry, capabilities, detector, real CLI
smithers-build test //.smithers/flows/...      # the same suite as a build target
```

Source checkouts run `packages/smithers/src/bin.ts` even beside `dist`.
Installed packages run their compiled entry point.

The hosted coding security checks run in `codingNative`, outside the cached
ordinary runner. This Node host fixture uses Node's synchronous module hooks
and is excluded from `codingNativeBun`. The gate requires JJ and the executable
named by `SMITHERS_WORKSPACE_JJ_EXPORT_BINARY` (or `smithers-jj-export` on `PATH`)
and declares their binary identities. The fixture also fails directly when its
helper cannot be resolved; missing tools cannot turn its composed-host checks
into skipped successes.

## Release packing

`smthrs build //.smithers/flows:releasePack` builds every library dependency and
validates its ESM, declarations and CommonJS before packing, without rebuilding
the same package inside the pack step. Standalone `release/pack` rebuilds from
source. The graph's `--built` mode requires those library dependency edges.
