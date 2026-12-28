---
title: "API reference"
description: "Every public export of @smthrs/registry: the FlowDescriptor model, the Discovery and Registry services, markdown flow compatibility, disclosure projections, the executable bridge, workflow packs, and the typed failures."
---

`@smthrs/registry` exports 13 modules from its root entry point. All except
`Bundled` are also importable from `@smthrs/registry/<Module>`; import
`Bundled` from the root:

```ts
import { Descriptor, Discovery, Registry } from "@smthrs/registry"
// or
import * as Registry from "@smthrs/registry/Registry"
```

`@smthrs/registry/internal/*` and `@smthrs/registry/*/index` are not public.
`@smthrs/registry/package.json` is exported.

Services and tags are Effect constructs: a `Layer` provides a service, and an
effect reads it from context. For the authoring model behind flows, actions,
and interpreters, see the [`@smthrs/flow` reference](/api/flow). For the
declaration values a discovered body carries, see the
[`@smthrs/core` reference](/api/core).

| Module                                    | What it owns                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| [`Descriptor`](#descriptor)               | The serializable `FlowDescriptor` and every value it is built from.                |
| [`Discovery`](#discovery)                 | The service that walks one source root and returns a `SourceScan`.                 |
| [`MarkdownFlow`](#markdownflow)           | Markdown and Agent Skills compatibility.                                           |
| [`ModuleFlow`](#moduleflow)               | A `flow.ts` or `flow.vibe` module's descriptor and tag, read without importing it. |
| [`Registry`](#registry)                   | The refreshable, first-found-wins catalog and its layers.                          |
| [`Disclosure`](#disclosure)               | The compact projections a model and an autocomplete list are shown.                |
| [`Executable`](#executable)               | Turning a descriptor into a runnable `@smthrs/flow` value.                         |
| [`ExecutionSnapshot`](#executionsnapshot) | Durable admitted source closures and approved descriptor restoration.              |
| [`Pack`](#pack)                           | Manifests, content addresses, compatibility ranges, and merge precedence.          |
| [`RegistryError`](#registryerror)         | The typed failures and their constructors.                                         |
| [`LoadGuard`](#loadguard)                 | Run-time refusal of unmeasured project loads.                                      |
| [`Bundled`](#bundled)                     | Catalogs of host-imported declarations without filesystem discovery.               |
| [`Prompt`](#prompt)                       | Compiles typed MDX prompts to Markdown text components.                            |

## Example

```ts
import * as NodeServices from "@effect/platform-node/NodeServices"
import { Registry } from "@smthrs/registry"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

const registry = Registry.layerProject({ root: process.cwd() }).pipe(Layer.provide(NodeServices.layer))
const flows = Registry.Registry.use((catalog) => catalog.list())

console.log(await Effect.runPromise(flows.pipe(Effect.provide(registry), Effect.orDie)))
```

## Prompt

`Prompt.compile(source)` is an Effect that compiles MDX into an ESM module
whose default export renders Markdown text, and fails on malformed MDX.
Compilation parses code without evaluating expressions. The module is
evaluated by the same verified loader as its importing flow.

The MDX compiler loads the first time a prompt compiles, never when the
registry loads. A host that only runs flows, such as an agent in a browser's
dedicated worker, never loads it. Under the `browser` export condition its
Markdown parser calls `document` while it loads, and a worker has none.

`Prompt.Component<Props>` types the props of one concrete prompt import.
Declare it in a sibling `prompt.d.mdx.ts`; there is no untyped wildcard import.
`Prompt.Content` is the content the text JSX runtime accepts.

`@smthrs/registry/Prompt/jsx-runtime` exports `jsx`, `jsxs`, `Fragment`, and
`render(content)`. Markdown elements render as Markdown text; expressions and
imported components use ordinary MDX semantics. See [MDX prompts](./guides/mdx-prompts.md).

## Bundled

Catalogs of flow declarations the host already imported, without filesystem
discovery. Import this module with `import { Bundled } from "@smthrs/registry"`.

```ts
class BundledError {
  readonly _tag: "BundledError"
  readonly code: "duplicate_name" | "not_found"
  readonly name: string
}

interface Catalog<F extends RuntimeFlow.Any = RuntimeFlow.Any> {
  readonly list: () => Effect.Effect<ReadonlyArray<F>>
  readonly get: (name: string) => Effect.Effect<F, BundledError>
}

const make: <F extends RuntimeFlow.Any>(
  flows: ReadonlyArray<F>
) => Effect.Effect<Catalog<F>, BundledError>
```

`make` copies the declarations and refuses duplicate tags with
`duplicate_name`. `list` returns a new array; `get` resolves by tag or fails
with `not_found`. The declarations retain their schemas, capabilities, and
executable identity. The host still supplies their runtime registrations.

## Descriptor

The serializable values discovery produces. Every one of them is a schema, so a
descriptor round-trips through JSON, a journal, or a wire without losing a
field. [Descriptors](./concepts/descriptors.md) explains the model.

### Descriptor.FlowDescriptor

```ts
class FlowDescriptor {
  readonly name: string
  readonly description: string
  readonly body: BodyRef
  readonly input: SchemaRef
  readonly output: SchemaRef
  readonly model: Option.Option<ModelSelection>
  readonly flows: ReadonlyArray<string>
  readonly capabilities: ReadonlyArray<string>
  readonly effects: EffectDeclaration
  readonly placement: Option.Option<Placement>
  readonly sandbox?: SandboxSelection
  readonly modelInvocable: boolean
  readonly budget?: FlowBudget
  readonly path: string
  readonly frontmatter: Record<string, Schema.Json>
  readonly provenance: Provenance
}
```

The discovered metadata for one flow, excluding its unloaded body content.
`frontmatter` retains every declared key verbatim, including keys discovery
does not use. `budget` is absent for a flow that declares none; read it through
`budgetOf` rather than from the field.

`sandbox` is absent for a flow that selects none. Markdown frontmatter selects
one with `sandbox: { provider, network?, cpus?, memoryMib?, timeoutSecs? }`:
`provider` is one of `SandboxProvider` (`aws`, `cloudflare`, `command`,
`container`, `daytona`, `directory`, `just-bash`, `kubernetes`, `microsandbox`,
`vercel`), `network` is `none`, `open`, or `{ allow: [hosts] }` of host names (absent,
the provider's default applies; `microsandbox` then gives no network), `cpus` is a positive
finite number, and the other limits are positive whole numbers. `SandboxSelection`
enforces these limits when decoding descriptors too. A selection places the
flow in `sandbox`. An unknown provider or key, a malformed option, or a
`placement` other than `sandbox` refuses the flow with `invalid_sandbox`.

### Descriptor.executionDigest

```ts
const executionDigest: (descriptor: FlowDescriptor) => string | undefined
```

Hashes the descriptor's complete measured source identity and discovered
metadata, including model, parameters, body location, and authority. Hosts
include this identity in the approved plan. It returns `undefined` when the
descriptor has no `body.contentDigest`: the descriptor may be displayed, but
`AgentSession` refuses to execute a prompt without a measured, approved identity.

Locations count relative to `provenance.root`. Each path under the root is
hashed relative to it, and the root itself is not hashed, so the same bytes
discovered under two roots (two checkouts, or two hosts' state directories)
have one identity. A plan prepared on one host can therefore run its checks on
another. Changed bytes, a file moved within the root, or any changed metadata
give a new identity. Discovery resolves the source root before walking it, so
relative roots such as `./flows` and their absolute equivalents have the same
identity. Windows drive and UNC paths use `/` in their root-relative identity.
A path outside the root is hashed as recorded.

The repository host also binds its own policy identity to reserved job
descriptors. In source mode it measures every TypeScript file in
`.smithers/flows/repository`, including the semantic judge and its helpers, together with
the other host sources and prompt bodies. A change to those bytes changes the
job's execution digest; without an admitted source snapshot, `Registry.loadBody`
refuses a previously approved digest with `execution_changed`. A compiled host uses its bundled artifact digest.

### Descriptor.declarationDigest

```ts
const declarationDigest: (descriptor: FlowDescriptor) => string
```

Hashes one flow's complete declaration. This is the single declaration identity
for `FlowDescriptor`: `@smthrs/chain` keys its catalog entries with it and
`@smthrs/harness` folds it into every call identity, so one declaration is one
number everywhere.

Every top-level field is material. Within `provenance` the only deliberate
exclusion is `pack`, which describes where discovery found the declaration
rather than what the call depends on. `capabilities` is sorted because a set is
what it means; every other array hashes in declaration order. Absent `Option`
and optional fields hash as `null`.

Measured `lockfiles` contribute their relative root and digest. When absent,
this field is omitted from the hash to preserve historical declaration identities.

Unlike `executionDigest` this is always defined. It identifies what was
declared, not whether the source bytes were measured, so a descriptor with no
`body.contentDigest` still has a declaration identity to key against.

### Descriptor.SourceScan

```ts
class SourceScan {
  readonly entries: ReadonlyArray<FlowDescriptor>
  readonly warnings: ReadonlyArray<DiscoveryWarning>
}
```

The result of scanning one source. `entries` is sorted by source path and
`warnings` by path, then code, then message, so two scans of one tree return
identical values.

### Descriptor.Source

```ts
interface Source {
  readonly source: string
  readonly root: string
  readonly naming: "path" | "frontmatter"
  readonly system?: boolean | undefined
  readonly optionalRoot?: boolean | undefined
  readonly confinementRoot?: string | undefined
  readonly retiredRoot?: string | undefined
}
```

One discovery source. `source` is opaque caller-supplied metadata copied onto
each descriptor's provenance. `naming` selects whether a flow's name comes from
its directory path below `root` or from the file's own `name` field.
`system: true` protects this source's names: a later source's flow of the same
name is dropped with a `duplicate_name` warning, and a system source that
arrives after the name was claimed is a `system_collision` failure.
`confinementRoot` is a directory whose real path bounds the scan: a directory,
entry file or imported module that resolves outside it is refused with
`outside_root`. `undeclaredCapabilities` decides what a markdown flow with no
`capabilities` field receives: `"all"` (the default) is the wildcard and
`"none"` is the empty list.
`optionalRoot: true` returns an empty scan when `root` is absent, checked on
every scan. It does not suppress access failures or a non-directory root.
Sources are required by default; declared pack roots remain required.
`confinementRoot` bounds directories and selected entry files to that root
when the host can resolve the root's real path. `Pack.sources` sets it to the pack
root; ordinary project sources leave it unset.
`retiredRoot` names a directory the source's flows moved out of. Nothing there
loads. When it holds any entry file, the scan reports one `retired_root`
warning whose `path` is that directory. `Registry.projectSource` sets it to
`<root>/flows`.

### Descriptor.projectFlowsDirectory

```ts
const projectFlowsDirectory: ".smithers/flows"
const retiredProjectFlowsDirectory: "flows"
const retiredRootMessage: string
```

Where a project keeps its flows, relative to the project root, and where it
kept them before. Every host derives a project's flow location from these
constants. `retiredRootMessage` is the `retired_root` warning text:
`Flows in flows/ are not loaded; move them to .smithers/flows/.`

### Descriptor.Provenance and Descriptor.PackRef

```ts
class Provenance {
  readonly source: string
  readonly root: string
  readonly pack?: PackRef
}

const PackRef: Schema.Struct<{
  name: Schema.NonEmptyString
  version: Schema.NonEmptyString
  origin: Schema.Literals<["local", "installed"]>
}>
```

Where a descriptor came from. `pack` is absent for a descriptor a plain source
produced and present only when a pack manifest named the directory the entry
was found in. `origin` is what decided a name collision between packs, so an
operator reading a descriptor can tell which half of the merge it survived.

### Descriptor.BodyRef, BodyRefMarkdown, BodyRefModule

```ts
class BodyRefMarkdown {
  readonly _tag: "Markdown"
  readonly path: string
  readonly baseDirectory: string
  readonly contentDigest?: string
}

class ModuleImport {
  readonly path: string
  readonly contentDigest?: string
  readonly computed?: true
}

class BodyRefModule {
  readonly _tag: "Module"
  readonly path: string
  readonly contentDigest?: string
  readonly imports?: ReadonlyArray<ModuleImport>
  readonly hostImports?: ReadonlyArray<string>
}

const BodyRef: Schema.Union<[typeof BodyRefMarkdown, typeof BodyRefModule]>
```

A serializable locator and content address for a body that is loaded only on
demand. `baseDirectory` is the directory a markdown flow's own resource paths
resolve against. `contentDigest` is the SHA-256 of the complete source bytes
measured during discovery, as 64 lowercase hexadecimal characters. Every
constructor supplies it. The field is optional only so a descriptor journaled
by an older version, before the digest existed, still decodes. `Registry.loadBody`
verifies source bytes before returning a prompt or module locator, and
`Executable.fromDescriptor` verifies source before loading it. A missing digest
or mismatch is `body_unavailable`; refresh the registry before loading it.

`contentDigest` measures the entry file. `imports` measures its project
closure: modules reached transitively through literal relative `import`,
`export … from`, `import()`, `require()` or `import.meta.require()` specifiers,
as paths relative to the entry's directory plus the digest of their bytes.
These records enter `Descriptor.executionDigest` and are re-measured before
anything is imported. The default loader writes the verified bytes of the
whole closure as private siblings and rewrites each static link to its
target's measured sibling. It never follows those links to live project files.
Measured project loads through `import()`, `require()` or `import.meta.require()`
are refused with `body_unavailable`: discovery can measure a literal target,
but those calls cannot guarantee fresh bytes through the host module cache. The field is ABSENT, not empty, when the entry
loads nothing beside itself, so such a module hashes exactly as it did before
the field existed. A bare specifier that a loader maps onto project files is
measured too: a package.json `imports` entry (`#impl`), and a tsconfig or
jsconfig `paths` alias or `baseUrl` in any directory above the entry, followed
through `extends`. Config inheritance shares completed options within each scan,
so diamond-shaped `extends` graphs do not repeat work for every path. Inheritance
is limited to 64 configs per chain and 4,096 uncached evaluations per root config,
including cycle-dependent options. Exceeding either limit records the bare
specifier as unpinnable with the config path and reason; loading refuses it.
The files they name are pinned like relative imports. Other
bare specifiers resolve into installed packages and are not measured. A
`ModuleImport` with no `contentDigest` is a specifier discovery could not pin:
one that resolves to no file, a module it could not read, an `import()` or
`require()` whose target is computed, any `createRequire` or `module` import,
`require` used as a value rather than called, an absolute or `file:`
specifier, a `#` specifier with no relative `imports` target, a self-import of
the flow's own package through `exports`, or a closure past its bound. Its `path` then carries that reason instead of a
location, and `Executable.fromDescriptor` refuses to run such a module.

Type-only imports, including `type T = import("./types.ts").T` and
`typeof import("./types.ts")` in type annotations, are measured conservatively
but erased before execution. They do not trigger the runtime-load refusal.
An expression such as `const kind = typeof import("./impl.ts")` still loads
code at runtime and remains refused.

One of those reasons is different in kind. A module that computes the target of
a load (`import(name)`, `createRequire(...)`, `require` passed as a value, an
import of `node:module`) names its file only when the load runs, which is how a
flow loads the TypeScript, linter or bundler configuration of the repository it
works on. Its record carries `computed: true`, and `Executable.fromDescriptor`
runs it on a host that provides a [`LoadGuard`](#loadguard) and uses the default
loader. Every other host refuses it like any other unpinned record. Source the
scan could not read to its end is never `computed`: it can hide a static load.

`hostImports` names builtins, relative native `.node` addons and external package
specifiers found in that project closure. The native host projects this sorted
inventory into `envelope.hostImports` on plan and approval cards, bound to their
digest. These modules run with host authority outside guarded capabilities.
External packages are listed conservatively: this is not a native dependency
audit or JavaScript confinement.

The pin covers the loads a static scan of the source can read. It is not a
sandbox: a module that hides a load from the scan, for example behind
`eval`, `new Function`, or a member access whose name is computed at run time,
loads a file the pin does not measure. That hiding code is itself in the
digested source the approver reviews.

A computed load is decided when it runs instead, by the host's
[`LoadGuard`](#loadguard).

### Descriptor.FlowBody, FlowBodyPrompt, FlowBodyModule

```ts
class FlowBodyPrompt {
  readonly _tag: "Prompt"
  readonly text: string
  readonly baseDirectory: string
  readonly inputs?: ReadonlyArray<PromptInput>
}

interface PromptInput {
  readonly name: string
  readonly default: string
}

class FlowBodyModule {
  readonly _tag: "Module"
  readonly path: string
}

const FlowBody: Schema.Union<[typeof FlowBodyPrompt, typeof FlowBodyModule]>
```

What `Registry.loadBody` returns. A markdown body arrives as its text with the
frontmatter removed; a module body arrives as the path to import. `inputs` holds
the [inputs the frontmatter declares](#declared-inputs), and is absent when it
declares none.

### Descriptor.SchemaRef and its five variants

```ts
class SchemaRefMarkdownArgs {
  readonly _tag: "MarkdownArgs"
}
class SchemaRefMarkdownOutput {
  readonly _tag: "MarkdownOutput"
}
class SchemaRefModule {
  readonly _tag: "Module"
  readonly path: string
  readonly field: "input" | "output"
  readonly document?: Schema.Json
}
class SchemaRefNone {
  readonly _tag: "None"
}
class SchemaRefInline {
  readonly _tag: "Inline"
  readonly document: Schema.Json
}

const SchemaRef: Schema.Union<[
  typeof SchemaRefMarkdownArgs,
  typeof SchemaRefMarkdownOutput,
  typeof SchemaRefModule,
  typeof SchemaRefNone,
  typeof SchemaRefInline
]>
```

A serializable locator for a flow's input or output schema.

`MarkdownArgs` and `MarkdownOutput` are the fixed markers every markdown flow
carries: its input is `{ args: string }` and its output is a string. `Module`
records the field location on a module's default `Flow.make` value, so
discovery can name a schema without evaluating the module that defines it.
For a proven literal primitive payload, its optional `document` contains
display metadata. The module locator still selects the actual admission decoder.
`None` is a flow that declared neither.

`Inline` carries an admission schema by value, as a
`Schema.toJsonSchemaDocument` output kept as plain JSON. The other four are
locators, including a `Module` with optional display metadata. A host that
binds a declaration it already holds has the schema
itself and nothing to locate, and a locator pointing at a synthetic path would
be unreadable downstream. Use `Inline` when the binding already has the schema in memory.

`Descriptor.inputDocument(ref)` returns an inline or optional module document
unchanged, or the JSON Schema document for markdown's required `{ args: string }`
input. It returns `undefined` for an absent reference, `None`, `MarkdownOutput`,
or a module without proven display metadata. Reading this metadata never
evaluates a repository module.

### Descriptor.EffectDeclaration, EffectTier, Placement

```ts
const EffectTier: Schema.Literals<["sealed", "compensable", "irreversible"]>
const Placement: Schema.Literals<["client", "local", "sandbox", "remote"]>

const EffectDeclaration: Schema.Struct<{
  reads: Schema.Array<Schema.String>
  writes: Schema.Array<Schema.String>
  mode: Schema.Literals<["hermetic", "expected"]>
  onConflict: Schema.Literals<["serialize", "lane", "fail"]>
  tier: typeof EffectTier
}>
```

The canonical effect declaration shared with [`@smthrs/core`](/api/core).
`mode: "hermetic"` claims the two path sets are complete, which is what a hard
boundary enforces; `expected` records a deviation rather than refusing the
result. `tier` is the reversibility claim, and it is what decides whether a
result may be reused. See [Declared authority](./concepts/authority.md).

`Placement` is the serializable literal a descriptor records.
`Executable` projects it into the `@smthrs/core` tagged value at load time.

### Descriptor.FlowBudget, BudgetCeiling, budgetUnbounded, budgetOf

```ts
const BudgetCeiling: Schema.Int // > 0 and <= Number.MAX_SAFE_INTEGER

const UsdCeiling: Schema.Finite // > 0

const FlowBudget: Schema.Struct<{
  tokens: Schema.optional<typeof BudgetCeiling>
  milliseconds: Schema.optional<typeof BudgetCeiling>
  usd: Schema.optional<typeof UsdCeiling>
  onExceeded: Schema.optional<typeof BudgetOnExceeded>
  deadline: Schema.optional<typeof BudgetCeiling>
}>

const budgetUnbounded: FlowBudget
const budgetOf: (descriptor: FlowDescriptor) => FlowBudget
const deadlineMillis: (value: unknown) => number | undefined
```

The tokens, milliseconds and dollars a flow declares that a control plane
should approve for one of its runs. Tokens and milliseconds are positive safe
integers, so the schema refuses zero, a negative, a fraction, `NaN`, and
anything past `Number.MAX_SAFE_INTEGER`; `usd` is a positive finite amount, so
`0.5` is fifty cents. `deadline` is the milliseconds of wall-clock time one run
may take from its first start, read from the frontmatter's top-level `deadline`.
Every field survives durable JSON unchanged.

`BudgetCeiling`, `UsdCeiling`, `BudgetOnExceeded`, `SandboxProvider` and
`SandboxSelection` are [`@smthrs/core`](/api/core)'s `Markdown` schemas,
re-exported, and `FlowBudget` is core's `Markdown.Budget` plus `deadline`, so a
descriptor and the flow lowered from it read one definition.

`budgetUnbounded` is the budget of a flow that declares no ceiling. It is
a named frozen value rather than a `{}` written at each host, for the same
reason `@smthrs/agent`'s `Budget.layerUnbounded` is a named layer: giving up
spending enforcement is a decision a reader has to be able to see.

`budgetOf` is how a host reads the field. It answers an absent `budget` with
`budgetUnbounded` and returns a frozen copy otherwise, so one host cannot
rewrite the ceiling every other undeclared descriptor reports.

`deadlineMillis` reads a deadline the way frontmatter and `smthrs flow start
--deadline` write one: a duration such as `30 minutes`, or whole milliseconds as
a number or numeric string. Anything that is not a positive safe integer of
milliseconds answers `undefined`.

### Descriptor.DiscoveryWarning and DiscoveryWarningCode

```ts
class DiscoveryWarning {
  readonly code: DiscoveryWarningCode
  readonly path: string
  readonly name?: string
  readonly message: string
  readonly cause?: unknown
}
```

A non-fatal source-discovery diagnostic. Anything a scan can survive is
reported this way rather than raised, and read back through
`registry.warnings()`. The 36 codes are grouped by what they say:

| Group                  | Codes                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Naming and description | `missing_description`, `invalid_description`, `missing_name`, `invalid_name`, `directory_name_mismatch`, `name_field_ignored`, `duplicate_name`, `root_level_entry`                                                                                                                                                              |
| Declaration fields     | `unknown_frontmatter_key`, `invalid_allowed_tools`, `invalid_capabilities`, `invalid_budget`, `invalid_deadline`, `invalid_model`, `invalid_model_invocation`, `invalid_placement`, `invalid_sandbox`, `invalid_compatibility`, `invalid_license`, `invalid_metadata`, `unsupported_input_schema`, `unsupported_module_metadata` |
| Authority              | `unprojectable_authority`, `invalid_effect_declaration`, `invalid_effect_tier`                                                                                                                                                                                                                                                   |
| Source shape           | `multiple_entry_files`, `frontmatter_parse_error`, `non_serializable_frontmatter`, `symlink_cycle`, `outside_root`, `max_depth_exceeded`, `entry_too_large`, `unreadable`, `retired_root`                                                                                                                                        |
| Packs                  | `unknown_pack_key`, `shadowed`                                                                                                                                                                                                                                                                                                   |

`service` names a service missing during construction of a module's exported `layer`.
The optional export is built once in a scoped host context; see
[Module action implementations](./guides/run-a-discovered-flow.md#module-action-implementations).

Each code, with its cause and its fix, is in
[Diagnose a flow that did not appear](./guides/diagnose-a-missing-flow.md).

## Discovery

Portable, metadata-only discovery of markdown and module-backed flows.

### Discovery.Discovery

```ts
interface Discovery {
  readonly scan: (source: Descriptor.Source) => Effect.Effect<SourceScan, DiscoveryError>
}

const Discovery: Context.Service<Discovery, Discovery>
```

`scan` walks one source root and returns every descriptor it produced with
every diagnostic it collected. It never loads a body into the result and never
evaluates a module. A scan either produces a complete `SourceScan` or fails;
there is no partial scan.

Discovery follows symbolic links wherever the host `FileSystem.stat` does. A
visited-directory identity set, keyed on device and inode, stops cycles and
aliases with a `symlink_cycle` warning, and a depth ceiling bounds hosts that
cannot supply stable directory identities. When `confinementRoot` is set,
discovery checks the source root, every descended directory, and every selected
entry file before reading it. A real path outside the confinement root, or one
that cannot be resolved once the root resolves, produces `outside_root` and is
skipped. If the configured confinement root cannot resolve, discovery refuses the
source with `outside_root` before reading any directory contents.

### Discovery.make

```ts
const make: (fs: FileSystem.FileSystem, path: Path.Path) => Discovery
```

Creates the service from portable file-system and path services. A test with an
in-memory filesystem needs no platform bindings.

### Discovery.layer

```ts
const layer: Layer.Layer<Discovery, never, FileSystem.FileSystem | Path.Path>
```

Provides discovery from the current file-system and path services.

### Discovery.makeNoop, Discovery.layerNoop

```ts
const makeNoop: (overrides?: Partial<Discovery>) => Discovery
const layerNoop: (overrides?: Partial<Discovery>) => Layer.Layer<Discovery>
```

An explicit absence: `scan` answers an empty `SourceScan`. `overrides` replaces
the members a caller cares about and leaves the rest as the absence.

### Discovery.entrySizeLimit, Discovery.maximumTraversalDepth

```ts
const entrySizeLimit: number // 4 * 1024 * 1024
const maximumTraversalDepth: number // 32
```

The two resource ceilings a scan enforces. `entrySizeLimit` is the largest
entry file discovery admits; a larger one is skipped with `entry_too_large` and
contributes no descriptor, so a stray build artifact under a source root cannot
exhaust the process at layer construction.

A `stat` size past the limit skips the file unread. Otherwise discovery reads
at most `entrySizeLimit + 1` bytes through `FileSystem.stream`, independently
of the reported size. The extra byte detects overflow; `entry_too_large`
reports this measured lower bound without consuming the rest of the file.
Oversized entries are refused before hashing, decoding, or parsing.

`maximumTraversalDepth` bounds how many entry-name segments a walk descends.
The entry-name path is the flow name, so a deeper tree is a loop or a mistake,
and it is reported as `max_depth_exceeded`.

A third ceiling has no export: at most 64 KiB of an admitted file is decoded
and parsed looking for metadata. It bounds metadata parsing only.

For module entries, discovery also scans the complete source and walks its
import closure, bounded to 512 modules and 16 MiB per entry. It reads ancestor
`package.json`, `tsconfig.json` and `jsconfig.json` files to resolve project
aliases, and compiles `.mdx` helpers with `@mdx-js/mdx`. It never evaluates a
discovered flow module. TypeScript and VibeLang sources containing `import(...)` are also parsed with
`@babel/parser` to identify erased import types.

## MarkdownFlow

Discovery and prompt rendering for markdown-backed flows, including the Agent
Skills `SKILL.md` form.

### MarkdownFlow.Input, MarkdownFlow.Output

```ts
const Input: Schema.Struct<{ args: Schema.String }>
const Output: typeof Schema.String
```

The fixed input and output of every markdown flow. A markdown flow takes one
string and produces one string, which is why `Descriptor.SchemaRefMarkdownArgs`
and `SchemaRefMarkdownOutput` are markers rather than locators.

### Declared inputs

```ts
const inputKey: "smithers.input."
const isInputName: (name: string) => boolean
const inputPlaceholder: (name: string) => string
const inputsOf: (
  descriptor: { readonly frontmatter: { readonly [key: string]: unknown } }
) => ReadonlyArray<PromptInput>
const writeArgs: (values: Readonly<Record<string, string>>) => string
const readArgs: (args: string) => Readonly<Record<string, string>> | undefined
const fillInputs: (body: FlowBodyPrompt, input: unknown) => Result.Result<FlowBodyPrompt, string>
```

A markdown flow can declare several named inputs, each with a default, in its
frontmatter `metadata`. The body says where each one goes:

```md
---
description: Fix a file and check it
metadata:
  smithers.input.file: src/math.js
  smithers.input.check: npm test
---

Fix [args.file], then run [args.check].
```

A name has at most 32 characters: a lowercase letter, then lowercase letters,
digits, `-` and `_`. `args` is not a name, because it carries every input. A
malformed declaration reports `invalid_metadata` and the flow is not
discovered.

`fillInputs` replaces every `[args.<name>]` with that input's text and returns
the filled body. The launch input is text by name, either as the input object
itself or as a JSON object in `args`, which is what `writeArgs` writes. Any
other `args` text is the first input:

| Launch input                                | `file`        | `check`    |
| ------------------------------------------- | ------------- | ---------- |
| `{}` or `{ "args": "" }`                    | `src/math.js` | `npm test` |
| `{ "args": "src/tax.js" }`                  | `src/tax.js`  | `npm test` |
| `{ "file": "src/tax.js", "check": "make" }` | `src/tax.js`  | `make`     |
| `{ "args": "{\"check\":\"make\"}" }`        | `src/math.js` | `make`     |

An input that is left out or blank has its default. The body is read once, so a
value that looks like a placeholder stays as given, and nothing is evaluated.
An unknown name, a value that is not text, malformed JSON, or a placeholder the
flow does not declare is a failure whose message never repeats the launch input.

A flow that declares no input is not changed: `[args.file]` in its body is
ordinary text, and `args` is appended as before.

### MarkdownFlow.fromMarkdown

```ts
interface FromMarkdownOptions {
  readonly text: string
  readonly contentDigest?: string | undefined
  readonly path: string
  readonly baseDirectory: string
  readonly naming: "path" | "frontmatter"
  readonly name: Option.Option<string>
  readonly dirBasename: string
  readonly provenance: Provenance
}

interface FromMarkdownResult {
  readonly descriptor: Option.Option<FlowDescriptor>
  readonly warnings: ReadonlyArray<DiscoveryWarning>
}

const fromMarkdown: (options: FromMarkdownOptions) => FromMarkdownResult
```

Derives a markdown flow descriptor from already-read text, without retaining
the prompt body. `Discovery` calls it with a metadata prefix and the digest of
the whole file; a caller passing complete text may omit `contentDigest`, and
the digest of `text` is used.

`descriptor` is `Option.none()` when `description` is missing or empty, when
`capabilities` is neither a string array nor a space-separated string (such as
a mapping or an array containing mappings), or when `model` is an invalid list
(such as `model: []`). These refusals report `missing_description`,
`invalid_capabilities`, or `invalid_model`, respectively. A malformed
[declared input](#declared-inputs) is refused with `invalid_metadata`. An omitted
`capabilities` key projects wildcard authority; a space-separated string is
accepted with an `invalid_capabilities` warning. A blank `model` string or a
`model` mapping is ignored with an `invalid_model` warning, and the flow keeps
the default seat. Other malformed fields may
produce a descriptor with a conservative value. An unreadable
`disable-model-invocation` value sets `modelInvocable: false` with an
`invalid_model_invocation` warning; only omission or `false` enables model invocation.
Report `warnings` whether or not a descriptor was produced.

### MarkdownFlow.loadBody

```ts
const loadBody: (text: string, baseDirectory: string) => FlowBodyPrompt
```

Removes leading frontmatter and returns a `FlowBodyPrompt`. It removes nothing
else: a body's own markdown, including any later `---` rule, is preserved.

### MarkdownFlow.renderPrompt

```ts
const renderPrompt: (
  body: FlowBodyPrompt,
  input: { readonly args: string }
) => string
```

Renders a loaded markdown body for a model, using the compatible skill
convention: the body, then a fixed block naming where the flow's own files
live, then the caller's arguments when there are any. It does not fill declared
inputs: pass it what `fillInputs` returns, as `Registry.runPrompt` does.

```text
<the body text>

Supporting skill resources are available relative to this skill directory but are not loaded into context unless needed:
<skill_resources>
- Base directory: /absolute/path/to/the/skill
- Resolve relative resource paths from this directory and read only the files you need.
</skill_resources>

<args, when the caller supplied any>
```

The base directory is the absolute host path the descriptor was discovered
under, so a host that must not disclose its filesystem layout to a model should
render the body itself rather than through this helper.

### MarkdownFlow.toCoreFrontmatter

```ts
const toCoreFrontmatter: (descriptor: FlowDescriptor) => CoreMarkdown.MarkdownFrontmatter
```

Projects a descriptor into the one authoring value
[`@smthrs/core`](/api/core)'s `Markdown` module accepts. This is the deliberate
registry-to-core adapter boundary: metadata crosses it once and is not
independently reinterpreted downstream. `Executable` uses it to lower a loaded
markdown body into its annotations.

A capability declaration stays omitted when the source frontmatter omits it,
so the lowered flow inherits its caller's grant. An explicit list, including
`[]` to deny every capability, becomes the native flow and action ceiling.

Every limit the author declared crosses it: `modelInvocable`, the budget's
ceilings, the sandbox selection, and the run deadline, which the descriptor
folds into `budget` and core takes as the flow's own `deadline`. The lowered
flow therefore carries `Flow.ModelInvocable`, enforces the deadline, and
exposes `budget` and `sandbox`:

```ts
const flow = CoreMarkdown.lowerMarkdown(MarkdownFlow.toCoreFrontmatter(descriptor), prompt)
```

## ModuleFlow

Discovery for `flow.ts` and `flow.vibe` modules, whose default export is `Flow.make("<tag>", { ... })`.

### ModuleFlow.fromModule

```ts
interface FromModuleOptions {
  readonly text: string
  readonly contentDigest?: string | undefined
  readonly path: string
  readonly naming: "path" | "frontmatter"
  readonly name: Option.Option<string>
  readonly dirBasename: string
  readonly provenance: Provenance
  readonly imports?: ReadonlyArray<ModuleImport> | undefined
  readonly hostImports?: ReadonlyArray<string> | undefined
}

interface FromModuleResult {
  readonly descriptor: Option.Option<FlowDescriptor>
  readonly tag: Option.Option<string>
  readonly warnings: ReadonlyArray<DiscoveryWarning>
}

const fromModule: (options: FromModuleOptions) => FromModuleResult
```

Derives a module flow descriptor from already-read source text without
importing or evaluating it. `Discovery` calls it for every `flow.ts` or `flow.vibe` entry with
a metadata prefix, the digest of the whole file and the module's closure; a
host that keeps a flow's source outside a file system, such as a database row
or an editor buffer, calls it with the complete text, and the digest of `text`
is used.

The description, payload and success schemas, `flows`, `capabilities`,
`effects`, `model`, `modelInvocable`, `budget` and a leading placement
directive (`"use sandbox"`) come from the literal declaration. `tag` is the
string literal `Flow.make` takes as its first argument; it is `Option.none()`
for a record declaration or a tag the reader can't evaluate, such as a
variable or a template with a substitution. The descriptor's `name` is the
path-derived `name` in a path-named source and `dirBasename` otherwise, so a
caller that requires the tag to match the name compares the two itself.
`Executable` refuses a differing tag that another entry, a host delegate or the
registry already answers to (`invalid_module`).

`descriptor` is `Option.none()` when the declaration has no literal
description (`missing_description`). Metadata the reader can't project is
reported as `unsupported_module_metadata`, with the line when it has one, and
projected conservatively. In a path-named source, a `name` field that differs
from the path is reported as `name_field_ignored`. Report `warnings` whether or
not a descriptor was produced.

## Registry

The refreshable, first-found-wins catalog a host consumes.

### Registry.Registry

```ts
interface Registry {
  readonly snapshots?: ExecutionSnapshot.Service | undefined
  readonly list: () => Effect.Effect<ReadonlyArray<FlowDescriptor>>
  readonly visible: () => Effect.Effect<ReadonlyArray<FlowDescriptor>>
  readonly get: (name: string) => Effect.Effect<FlowDescriptor, RegistryError>
  readonly getOption: (name: string) => Effect.Effect<Option.Option<FlowDescriptor>>
  readonly loadBody: (
    name: string,
    expectedExecutionDigest?: string
  ) => Effect.Effect<FlowBody, RegistryError | DiscoveryError>
  readonly runPrompt: (
    name: string,
    input: MarkdownFlow.Input
  ) => Effect.Effect<MarkdownFlow.Output, RegistryError | DiscoveryError>
  readonly refresh: () => Effect.Effect<void, RegistryError | DiscoveryError>
  readonly warnings: () => Effect.Effect<ReadonlyArray<DiscoveryWarning>>
}

const Registry: Context.Service<Registry, Registry>
```

| Member      | What it answers                                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list`      | Every descriptor, in deterministic first-found order.                                                                                                                                |
| `visible`   | The descriptors whose `modelInvocable` is true.                                                                                                                                      |
| `get`       | One descriptor, or `RegistryError { code: "not_found" }`.                                                                                                                            |
| `getOption` | One descriptor as an `Option`. It cannot fail.                                                                                                                                       |
| `loadBody`  | Returns the body locator or prompt, optionally checking the approved execution identity first. Source bytes are checked against the discovery digest; unmeasured bodies are refused. |
| `runPrompt` | A markdown body rendered as a prompt, its declared inputs filled. A module flow is `not_prompt_flow`; `args` that cannot fill the inputs are `invalid_input`.                        |
| `refresh`   | Rescans every configured source and replaces the snapshot.                                                                                                                           |
| `warnings`  | Every discovery and collision diagnostic.                                                                                                                                            |

Reads are atomic per operation: each observes one complete snapshot. A
successful `refresh` between calls can replace or remove a listed descriptor,
so a later `get` may return a different descriptor or fail with `not_found`.
Retain returned descriptors when you need the values from that read; they do
not pin later registry calls or filesystem contents. Cross-call consistency
would require adding an explicit snapshot handle to the API; none is currently
exposed.

`refresh` replaces the snapshot only after every source succeeds. A failed
rescan leaves the previous complete snapshot serving reads. Overlapping
`refresh` calls run one at a time, so the refresh that started last publishes
last.

`loadBody` and `runPrompt` are the only two members that touch the filesystem.

Pass the plan's `executionDigest` to `loadBody` when loading an approved flow.
With `snapshots`, an admitted approved descriptor and its verified bytes can be
restored after a live edit, deletion, or restart. A missing or invalid snapshot
or changed project lockfile refuses restoration. Without snapshots, a descriptor
that no longer matches fails with `execution_changed`; a changed markdown file
fails with `body_unavailable`. Refreshing does not authorize new work.

### Registry.Config and Registry.PackConfig

```ts
interface Config {
  readonly snapshots?: ExecutionSnapshot.Service | undefined
  readonly sources: ReadonlyArray<Descriptor.Source>
  readonly packs?: PackConfig | undefined
}

interface PackConfig {
  readonly installed: ReadonlyArray<Pack.Installed>
  readonly runtimeVersion: string
  readonly lockfileRoot?: string | undefined
}
```

Sources are scanned in caller order, and the canonical order is system,
project, plugin, then foreign. Packs are scanned after every source and folded
in under the same first-found rule, so a source entry shadows a pack entry of
the same name. Precedence among packs is the pack's `origin`, not caller order.

`runtimeVersion` is required rather than optional because it is the only thing
a pack's `requires.smithers` can be checked against. An optional field would
silently skip the check for every caller that forgot it.

`lockfileRoot` binds every pack descriptor to that root's lockfiles, as a
source's `lockfileRoot` does. A lockfile change then gives a pack flow a new
execution identity that admission can approve. Without it, the first admitted
snapshot keeps refusing the flow with `lockfile_changed` after any lockfile
change.

### Registry.make, Registry.layer

```ts
const make: (config: Config) => Effect.Effect<
  Registry,
  RegistryError | DiscoveryError,
  Discovery | FileSystem.FileSystem | Path.Path
>

const layer: (config: Config) => Layer.Layer<
  Registry,
  RegistryError | DiscoveryError,
  Discovery | FileSystem.FileSystem | Path.Path
>
```

Scans the ordered sources and constructs the registry. Both copy the
configuration they were given, so mutating the `sources` or `packs.installed`
array afterwards changes nothing.

A name claimed twice resolves first-found with a `duplicate_name` warning. That
includes a pack or a later source that reuses the name of a flow from a source
declared `system: true`: the system flow is kept and the later flow is dropped,
so one colliding flow cannot deny the catalog. Only a `system: true` source
that arrives after another source claimed one of its names fails
`RegistryError { code: "system_collision" }`.

### Registry.ProjectOptions, Registry.projectSource and Registry.layerProject

```ts
const projectSource: (
  path: { readonly join: (...segments: ReadonlyArray<string>) => string },
  root: string
) => Descriptor.Source

interface ProjectOptions {
  readonly root: string
  readonly packs?: Registry.PackConfig | undefined
}

const layerProject: (options: ProjectOptions) => Layer.Layer<
  Registry.Registry,
  RegistryError | DiscoveryError,
  FileSystem.FileSystem | Path.Path
>
```

`projectSource` is the one source for a project's own flows:
`<root>/.smithers/flows`, path-named, optional, and with `<root>/flows` as its
`retiredRoot`. Every host that discovers a project builds its source here.

The registry a Node host discovers a project in: `<root>/.smithers/flows/**` first, then
every installed pack, all under one first-found registry, so a project flow
shadows a pack flow of the same name and `refresh` rescans both.

Packs are scanned through the registry's own pack path, so each pack descriptor
carries its `provenance.pack`, a name two packs both define is reported as
`shadowed`, and every pack's `requires.smithers` is checked against
`PackConfig.runtimeVersion`. The runtime version rides inside `PackConfig`
rather than beside it, so a caller cannot ask for packs without saying what
their range is checked against. `layerProject` sets `PackConfig.lockfileRoot`
to `root` unless the caller names one.

A project with no `.smithers/flows/` directory has no project entries. The
source stays configured with `optionalRoot: true`, so every `refresh()` checks
it again. Creating the first `.smithers/flows/<id>/flow.mdx`, `flow.ts` or `flow.vibe` makes
it discoverable on refresh in the same session. Removing `.smithers/flows/`
empties the project entries on refresh; recreating it makes them discoverable
again. Flows in a root `flows/` never load; each scan reports one
`retired_root` warning until they move. Pack entries remain,
and a missing declared pack directory fails with `invalid_pack`.

### Registry.layerFromDescriptors

```ts
const layerFromDescriptors: (
  entries: ReadonlyArray<FlowDescriptor>,
  warnings?: ReadonlyArray<DiscoveryWarning>
) => Layer.Layer<Registry, never, FileSystem.FileSystem | Path.Path>
```

Provides an in-memory descriptor snapshot while retaining lazy body loading.
Its `refresh` is a no-op, because it has no discovery sources. It still
requires `FileSystem` and `Path`, because `loadBody` still reads and
digest-checks a real file.

Duplicate names among `entries` resolve first-found with a `duplicate_name`
warning appended to the warnings supplied.

### Registry.layerFromPacks

```ts
const layerFromPacks: (
  packs: ReadonlyArray<Pack.Installed>,
  options: { readonly runtimeVersion: string }
) => Layer.Layer<
  Registry,
  RegistryError | DiscoveryError,
  Discovery | FileSystem.FileSystem | Path.Path
>
```

Scans a set of installed packs into one registry. This is `layer` with no
sources of its own, so `refresh` rescans every pack the same way it rescans a
source.

Every pack's `requires.smithers` is checked before anything is scanned, so an
incompatible pack fails at load rather than at the first call into one of its
flows. Precedence is the pack's `origin`, and a shadowed definition is reported
as a `shadowed` warning naming both packs. See
[Load workflow packs](./guides/load-packs.md).

A pack's manifest warnings travel with it: spread `Pack.read`'s result into an
`Installed` and add `origin`, and `registry.warnings()` reports them beside the
pack's scan warnings.

### Registry.makeNoop, Registry.layerNoop

```ts
const makeNoop: (overrides?: Partial<Registry>) => Registry
const layerNoop: (overrides?: Partial<Registry>) => Layer.Layer<Registry>
```

An explicit absence: `list`, `visible`, and `warnings` answer empty, `getOption`
answers `None`, `get`, `loadBody`, and `runPrompt` fail `not_found`, and
`refresh` succeeds. `overrides` replaces the members a caller cares about.

`layerNoop` requires nothing, so it composes into a test with no filesystem.

## Disclosure

The compact projections a client renders. Neither reads a path, a base
directory, a provenance, a frontmatter record, or a capability list. See
[Show a catalog to a model](./guides/show-flows-to-a-model.md).

### Disclosure.toEntries

```ts
const toEntries: (
  entries: ReadonlyArray<FlowDescriptor>
) => ReadonlyArray<{ readonly name: string; readonly description: string }>
```

Projects descriptors into slash-autocomplete entries, sorted by name. It does
not filter: a flow that opted out of model invocation is still one an operator
may run.

### Disclosure.toXml

```ts
const toXml: (entries: ReadonlyArray<FlowDescriptor>) => string
```

Renders the model-invocable descriptors as an agentskills-style
`<available_skills>` block, sorted by name. An empty catalog renders the empty
block rather than the empty string.

`toXml` filters by `modelInvocable` itself, so passing `list()` and passing
`visible()` produce the same XML.

Text is repaired before it is escaped. Every code point XML 1.0 forbids, every
lone surrogate, and every Unicode noncharacter (U+FDD0 through U+FDEF, and
U+FFFE and U+FFFF in every plane) is replaced with U+FFFD; then `&`, `<`, `>`,
`"`, and `'` are escaped. Tab, line feed, carriage return, combining marks, and
astral characters survive unchanged, so one malformed description degrades that
description rather than invalidating the catalog.

## Executable

Turning a discovered descriptor into something the durable engine runs.
[Delegation](./concepts/delegation.md) explains the model.

### Executable.Executable

```ts
interface Executable {
  readonly source?: VerifiedSource | undefined
  readonly quiesce?: ((executionIds: Iterable<string>) => Effect.Effect<void>) | undefined
  readonly descriptor: Descriptor.FlowDescriptor
  readonly declaredTag?: string | undefined
  readonly inspect?: (() => Graph.Inspection) | undefined
  readonly delegate: string | undefined
  readonly input: Schema.Top | undefined
  readonly prompt?: ((input: unknown) => string) | undefined
  readonly lowered: Lowered
  readonly invocation: (input: Schema.Json) => Invocation
  readonly flow: RuntimeFlow.Flow<
    string,
    typeof Payload,
    Schema.Codec<unknown, unknown>,
    Schema.Codec<unknown, unknown>,
    any
  >
  readonly layer: Layer.Layer<never, never, Registration>
}
```

One discovered flow, made runnable. `layer` registers the input adapter `flow`
with the runtime. When a module's declared tag equals its registry name, the
adapter uses `registry/entry/<digest>/<name>`, with the descriptor's execution
digest unless `adapterExecutionDigest` overrides it; otherwise it uses the
registry name. `declaredTag` retains the module's own tag. `input` exposes its
payload codec, `prompt` its optional typed renderer, and `inspect` its optional
declaration inspector. Discovery never calls that inspector.

`delegate` is the registered flow this descriptor hands its work to, and
`undefined` when the module IS the flow: a `.smithers/flows/<name>/flow.ts` or `flow.vibe` that
`export default`s a `@smthrs/flow` flow runs its own body, so its body is the
plan rather than one delegating node. The distinction is an authority one. A
delegate is host-registered code the descriptor never measured, so an approved
plan's envelope has to name it; a module that is its own flow is measured
instead, by `Descriptor.executionDigest` over its entry bytes and every module
that entry imports from beside itself.

### Executable.Options

```ts
interface Options {
  readonly initialFlows?: ReadonlyArray<string> | undefined
  readonly snapshots?: ExecutionSnapshot.Service | undefined
  readonly adapterExecutionDigest?: ((descriptor: Descriptor.FlowDescriptor) => string | undefined) | undefined
  readonly sourceRoot?: { readonly identity: string; readonly workspace: string } | undefined
  readonly delegates: ReadonlyArray<Delegate>
  readonly agent?: string | undefined
  readonly loadTimeoutMs?: number | undefined
  readonly load?:
    | ((path: string, source: {
      readonly bytes: Uint8Array
      readonly contentDigest: string
      readonly modules: ReadonlyMap<string, ClosureModule>
    }) => Effect.Effect<unknown, unknown>)
    | undefined
}
```

`delegates` is the set of registered runtime flows a descriptor may delegate
to. `agent` renames the fallback delegate for a host that calls its driver
something other than `agent`. `initialFlows` limits startup loading to the named
flows and their declared collaborators. Other measured descriptors remain in
`Catalog.deferred` for first use; omitting it loads every discovered entry.

`load` receives the resolved filesystem path (or the original `file:` URL),
the verified entry bytes, their SHA-256 `contentDigest`, and `modules`: the
verified bytes of the entry and of every module it reaches through static
relative imports, keyed by absolute path, with the static specifiers that name
another module of that closure. Custom loaders must evaluate those bytes and
key any evaluation cache by both source path and digest. Reopening the
original paths or caching only by path violates the integrity and refresh
contract. Existing one-argument loaders remain assignable but must adopt this
contract to support edited modules safely.

The default loader writes each module of the closure to an exclusively
created, owner-readable sibling of its original whose unique name includes the
entry digest, and rewrites each linked static specifier to name its target's
sibling. Each load evaluates the measured bytes of the whole closure under
fresh module identities, so an edited helper is adopted after a refresh and
import cycles stay cycles. Relative imports and package resolution retain each
module's directory; `import.meta.url` names the temporary sibling. Source
directories must be writable. Temporary files are removed when loading settles
or is interrupted. Measured project helpers reached through `import()` or
`require()`, tsconfig aliases, or conditional package mappings without one
static target are refused with `body_unavailable` before the entry is imported.
Those loads cannot guarantee fresh measured bytes through the host module
cache, and deferred calls can outlive sibling cleanup. Installed packages
without project mappings and Node/Bun builtins retain host trust and use the
normal host loader.

`executable.quiesce(executionIds)` blocks and joins this module's local
registered handlers for the specified native executions before explicit code
adoption retires the registration. It preserves durable receipts and does not
request cancellation. Other executions remain usable. A replacement executable
owns a fresh registration and may resume the same execution IDs.

`adapterExecutionDigest` lets a host retain the original plan's adapter
registration name when explicitly adopting new code. It changes the registration
name only; the descriptor, source verification, and approved executable digest
still identify the adopted bytes. Without it, the adapter uses the descriptor's
execution digest.

`sourceRoot` is a host-owned retained checkout of the same project. Approved
locators and executable digests stay under `identity`; entry bytes, schema
exports, imported helpers, project lockfiles and markdown resources load under
`workspace`.
Locators outside `identity`, changed entry bytes, and a changed or unmeasured
closure are refused. The host still verifies committed workspace routing and
run approval before recovery; relocation grants no execution authority.

`loadTimeoutMs` bounds each `catalog` entry, including custom loaders, and
defaults to `SMITHERS_FLOW_LOAD_TIMEOUT_MS`, or 30000 milliseconds when unset
or invalid. Supply a positive finite number. Expiry becomes
`ExecutableError { code: "load_timeout" }` naming the flow, source path,
and deadline. The catalog logs the refusal immediately and proceeds to the
next entry. Direct `fromDescriptor` and `fromRegistry` calls have no deadline
and log progress every 30 seconds.
Native imports cannot be cancelled: the deadline stops waiting and cleans up
temporary files, but cannot stop initialization resources or synchronous code
that blocks the event loop. Hosts needing termination must supply an isolated,
interruptible loader.

### Executable.Delegate

```ts
interface Delegate {
  readonly _tag: string
  readonly successSchema?: Schema.Top | undefined
  readonly errorSchema?: Schema.Top | undefined
  readonly call: (payload: Invocation) => PlanNode.Node<any, any, any>
  readonly execute: (
    payload: Invocation,
    options?: { readonly executionId?: string | undefined }
  ) => Effect.Effect<any, any, any>
}
```

A registered `@smthrs/flow` flow a descriptor may delegate to. The contract is
structural on purpose: a `Flow.make` value or a typed host delegate satisfies
it. Optional `successSchema` and `errorSchema` preserve the delegate's codecs;
omitting them retains the `Schema.Unknown` fallback. Both ways of reaching the flow are required because the descriptor
decides which one is used. A declared cache policy makes the delegation one
dispatched step with a child execution beneath it; no policy leaves it a call
in the caller's plan.

### Executable.Payload and Executable.Invocation

```ts
const Payload: Schema.Struct<{ input: Schema.optionalKey<Schema.Json> }>

const Invocation: Schema.Struct<{
  flow: Schema.String
  input: Schema.Json
  prompt: Schema.String
  model: Schema.NullOr<typeof Descriptor.ModelSelection>
  placement: Schema.NullOr<Schema.Literals<["client", "local", "sandbox", "remote"]>>
  placementOptions: Schema.NullOr<
    Schema.Struct<{
      image: Schema.optional<Schema.String>
      profile: Schema.optional<Schema.String>
      target: Schema.optional<Schema.String>
    }>
  >
  capabilities: Schema.Array<Schema.String>
  flows: Schema.Array<Schema.String>
}>
```

`Payload` is what a bridged flow is executed with: one JSON field, because the
caller is a CLI launch or a control-plane launch and neither knows the
descriptor's schema at the call site.

`Invocation` is what the delegate receives. It is a fixed serializable envelope
rather than the descriptor's own input schema, because a host registers one
delegate for many descriptors. It carries the two decisions a driver cannot
re-derive: `placement`, which selects the host a cell is spawned on, and
`model`, which selects the seat. `ModelSelection` accepts one string or a non-empty ordered list: the first seat is primary and the rest are fallbacks. The order is included in execution identity.

`prompt` is the rendered markdown body, or the empty string for a module flow.
It does not contain `input`, and inputs the flow declares are still written
`[args.<name>]`. A delegate that gives the body to a model calls
`Registry.runPrompt(flow, input)`, which fills them.

`placementOptions` decodes an absent key to `null`, so a journal row written
before the field existed still decodes on replay. The default applies to
decoding only: encoding still writes the key, so the step key an envelope
carrying a placement hashes to does not move.

The envelope, its arrays, and its JSON input are frozen, and the same values
are captured as the delegating node's durable identity.

### Executable.Lowered and Executable.lower

```ts
interface Lowered {
  readonly cache: CacheEnvironment.CachePolicy | undefined
  readonly priority: number | undefined
  readonly placement: CorePlacement.Placement | undefined
}

const lower: (
  descriptor: Descriptor.FlowDescriptor,
  annotations: Context.Context<never>
) => Lowered
```

The runtime decisions read off a loaded body and its descriptor. The body's
annotation bag wins over the descriptor's frontmatter, because the body is the
later and more specific statement, and frontmatter can express neither
`Flow.within(...)` nor a cache policy.

`cache` is read from `CacheEnvironment.CachePolicyAnnotation`. Declaring one
changes the shape of the plan and is gated on the descriptor's tier; see
[Reuse a discovered flow's result](./guides/reuse-a-flow-result.md).
`priority` reaches `NodeDraft.priority` for
[`@smthrs/engine-store`](/api/engine-store)'s `PlanScheduler`, which orders
scheduled plans and nothing on the `Interpreter` path.

### Executable.delegateOf

```ts
const delegateOf: (
  descriptor: Descriptor.FlowDescriptor,
  options?: { readonly agent?: string | undefined }
) => Effect.Effect<string, ExecutableError>
```

The registry name of the flow a descriptor delegates to. One named flow is the
delegate. No named flow delegates to the agent, and so does one that names
several while declaring a model, because a skill listing its tools is naming
what the model may call rather than what runs it. Several named flows and no
model is `ambiguous_delegate`.

### Executable.defaultAgent

```ts
const defaultAgent: string // "agent"
```

The delegate a descriptor runs on when it names no single flow of its own. A
markdown skill and a bodiless binding record with `model` both say a model does the
work; neither names the code that drives one.

### Executable.fromDescriptor, Executable.fromRegistry

```ts
const fromDescriptor: (
  descriptor: Descriptor.FlowDescriptor,
  options: Options
) => Effect.Effect<Executable, ExecutableError, FileSystem.FileSystem | Path.Path>

const fromRegistry: (
  name: string,
  options: Options
) => Effect.Effect<
  Executable,
  ExecutableError | RegistryError,
  Registry.Registry | FileSystem.FileSystem | Path.Path
>
```

Makes one descriptor runnable. Everything that can be refused is refused here,
before the flow exists: a missing delegate, an undecidable one, an unreadable
or changed body, a module that exports something else. A flow either function
returns is one the engine can drive.

Direct loads have no deadline and log progress every 30 seconds. A native
start or resume remains bounded by its admission window.

The delegate is resolved before the body is loaded. Both refusals are real, but
only one of them is about this host, and an operator reading "could not load"
would go looking in the wrong place.

### Executable.Catalog and Executable.catalog

```ts
interface Catalog {
  readonly deferred?: ReadonlyArray<Descriptor.FlowDescriptor> | undefined
  readonly executables: ReadonlyArray<Executable>
  readonly refused: ReadonlyArray<ExecutableError>
  readonly load?:
    | ((name: string) => Effect.Effect<Executable, ExecutableError | RegistryError | DiscoveryError>)
    | undefined
}

const Catalog: Context.Service<Catalog, Catalog>

const catalog: (options: Options) => Effect.Effect<
  Catalog,
  RegistryError | DiscoveryError,
  Registry.Registry | FileSystem.FileSystem | Path.Path
>
```

The loaded flows this host can run, the ones it declined, and the measured
descriptors deliberately deferred by `Options.initialFlows`. A project's
flows directory is a mixed set: some entries delegate to a flow this host
registered, others name a delegate only another host has, and one may simply be
broken. None of those is a reason to withhold the rest, so every refusal is
reported in `refused` carrying its code rather than raised. Each refusal is
logged before loading the next entry. Each entry has a catalog deadline:
`Options.loadTimeoutMs`, then `SMITHERS_FLOW_LOAD_TIMEOUT_MS`, then 30000 ms.
The environment setting must be positive and finite; invalid values use the
default. A timeout is `load_timeout`, separate from `body_unavailable`.

The live catalog provided by `layer` or `layerRefreshable` exposes `load(name)`.
It returns an already loaded executable or retries a `load_timeout` through
the direct path, registers the recovered body, and removes its refusal.
Concurrent first uses share the recovered executable. Other refusals remain
typed failures; retry does not adopt edited source bytes.

The service tag is provided by `layer`, so a command that lists or diagnoses
flows reads the same refusals the registration phase acted on instead of
rebuilding the catalog and hoping the two agree.

### Executable.layer

```ts
const layer: (options: RefreshOptions) => Layer.Layer<
  Catalog | Refresh,
  RegistryError | DiscoveryError,
  Registry.Registry | FileSystem.FileSystem | Path.Path | Registration
>
```

Registers every runnable discovered flow with the runtime, and provides the
[`Refresh`](#executablerefresh-executablerefreshed-and-executablerefreshoptions)
that rebuilds one of them later. This is the layer a host passes as the durable
runtime's registration phase.

A refusal is never silent: each one is logged as a warning naming the flow, the
code, the delegate it wanted, and what is registered instead, and the whole
`Catalog` is provided as a service.

The `Catalog` service object never changes identity. A reader that took it
while the host was composed keeps reading it after a rebuild, because a
rebuild swaps the snapshot behind the service rather than the service.

### Executable.Refresh, Executable.Refreshed and Executable.RefreshOptions

```ts
interface Refresh {
  readonly flow: (name: string) => Effect.Effect<Refreshed, RegistryError | DiscoveryError>
}

const Refresh: Context.Service<Refresh, Refresh>

type Refreshed =
  | { readonly _tag: "Registered"; readonly executable: Executable }
  | { readonly _tag: "Refused"; readonly error: ExecutableError }
  | { readonly _tag: "Removed" }
  | { readonly _tag: "Fixed" }

interface RefreshOptions extends Options {
  readonly refreshable?: ((descriptor: Descriptor.FlowDescriptor) => boolean) | undefined
}
```

Rebuilds one entry of a catalog the host is already serving from: rescan
discovery, load that flow's body from the bytes now on disk, register it with
the runtime, and swap it into the snapshot. No restart, and the previous body
stays registered until the new one is, so an execution dispatched across the
swap reaches one of them and never an unregistered tag. Refreshes are
serialized, so two rebuilds of one name cannot interleave.

`Refreshed` has four cases because a caller that cannot tell them apart cannot
say anything honest about the flow afterwards: `Registered` (runnable now),
`Refused` (this host will not run it, with the code and the delegate it
wanted), `Removed` (discovery no longer finds it), and `Fixed` (this host
holds that entry and left the catalog alone).

`refreshable` is what answers `Fixed`. A host serving part of its catalog out
of its own measured bundle answers `false` for those entries: their bytes are
the image it was shipped as, and rebuilding one from the working tree would
replace an admitted declaration with whatever is on disk. Every flow is
refreshable by default.

The default loader writes the verified bytes to a private sibling of the
source file, named by their content digest, and imports that, so new bytes
are a new module specifier and the ESM cache cannot answer with the previous
body. The sibling is created exclusively, so a name another writer already
holds costs the load one attempt and is never written through.

### Executable.layerRefreshable

```ts
const layerRefreshable: (built: Catalog, options: RefreshOptions) => Layer.Layer<
  Catalog | Refresh,
  never,
  Registry.Registry | FileSystem.FileSystem | Path.Path | Registration
>
```

Serves a catalog the host already built, and keeps one entry rebuildable.
`layer` is this plus the initial registrations, and is what a host with no
catalog of its own wants. Reach for this one when the host assembles the
catalog itself (several sources, or a loader per source) and registers the
result its own way: it adds the live `Catalog` and the `Refresh` beside it
without registering anything twice.

### Executable.Registration

```ts
type Registration = FlowRuntime | Action.Implementations | EffectDigest.Digest
```

What a registration layer still needs from its host: the flow runtime it
registers with, the action implementation table a bridged dispatch resolves
through, and the `Crypto` the bridge derives its delegate's child execution id
with.

### Executable.fileSpecifier

```ts
const fileSpecifier: (path: string) => string
```

A `file:` specifier for an absolute filesystem path, following
`pathToFileURL`'s escaping. It is written by hand rather than with `node:url`
so a package importing this conversion does not also require a Node builtin or
a bundler shim for one, and it is exported because `Options.load` receives a
path rather than a specifier.

A `#` or a `?` in a directory name is both a legal filename character and URL
syntax, and concatenating one unescaped truncates the specifier at it, so
`file:///a#b.ts` addresses `/a`. The loader then imports the wrong module, or
none, with nothing in the failure to say why.

### Executable.ExecutableError and ExecutableErrorCode

```ts
class ExecutableError {
  readonly _tag: "flows/registry/ExecutableError"
  readonly code:
    | "reserved_name"
    | "missing_delegate"
    | "ambiguous_delegate"
    | "load_timeout"
    | "body_unavailable"
    | "invalid_module"
    | "invalid_layer"
    | "missing_service"
    | "layer_failed"
  readonly flow: string
  readonly path?: string
  readonly delegate?: string
  readonly service?: string
  readonly available: ReadonlyArray<string>
  readonly message: string
  readonly cause?: unknown
}
```

A descriptor the bridge will not turn into a runnable flow. Hosts may also
report `reserved_name` for a repository entry that collides with a packaged
system name, before importing its module. `delegate` is
present whenever the refusal is about one named flow, and `available` lists the
delegates the host registered. That is the whole point of the type: the
engine's own unresolved-call defect names nothing, so an operator reading it
cannot tell which registration is missing.

`service` names a service missing during construction of a module's exported `layer`.
The optional export is built once in a scoped host context; see
[Module action implementations](./guides/run-a-discovered-flow.md#module-action-implementations).

Each code, with its cause and its fix, is in
[Troubleshooting](./troubleshooting.md).

## Pack

Workflow packs: a directory of flows with a manifest, a content address, and a
merge order. See [Load workflow packs](./guides/load-packs.md).

`Discovery` already answers "what flows are in this directory". A pack adds the
three things a shareable directory needs and a bare directory cannot carry: a
name and version so a descriptor can say where it came from, a content address
so a lock file can pin exactly the bytes that were installed, and a
compatibility range so a pack written against a newer runtime is refused at
load rather than halfway through a run.

### Pack.Manifest, Pack.Requires, Pack.Origin

```ts
class Manifest {
  readonly name: string // non-empty
  readonly version: string // non-empty
  readonly flows: ReadonlyArray<string>
  readonly skills?: ReadonlyArray<string>
  readonly requires?: Requires
}

const Requires: Schema.Struct<{ smithers: Schema.String }>
const Origin: Schema.Literals<["local", "installed"]>
```

The manifest as it is written in `pack.json`. `flows` and `skills` are
directory paths relative to the pack root, each scanned exactly the way an
ordinary registry source is. They are paths and not flow names on purpose: a
manifest that listed names would have to be re-edited every time a flow was
added, and the digest would then not change when one was.

Every path must be a safe pack-relative path: non-empty, with no `.` or `..`
segment, no NUL byte, no backslash, no leading `/`, and no drive prefix. The
schema refuses anything else.

`Requires` names only `smithers`. A pack is a set of flow declarations, and the
one thing that can make them unloadable is the runtime that reads them.

`Origin` decides a name collision. `local` is a pack the project owns, checked
in or linked into the working tree; `installed` is one a package manager or an
install verb put there. A local flow shadows an installed flow of the same
name, never the other way round.

### Pack.Installed and Pack.Scan

```ts
interface Installed {
  readonly manifest: Manifest
  readonly dir: string
  readonly origin: Origin
  readonly warnings?: ReadonlyArray<DiscoveryWarning> | undefined
}

interface Scan {
  readonly pack: Installed
  readonly entries: ReadonlyArray<FlowDescriptor>
  readonly warnings: ReadonlyArray<DiscoveryWarning>
}
```

One pack the host has decided to load, and where it came from. `dir` is the
pack root, and every manifest path is resolved against it. `Scan` is one pack's
scan, ready for `merge`.

### Pack.read

```ts
const read: (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  dir: string
) => Effect.Effect<
  {
    readonly manifest: Manifest
    readonly dir: string
    readonly warnings: ReadonlyArray<DiscoveryWarning>
  },
  RegistryError
>
```

Reads and decodes one pack's `pack.json`. A manifest that is missing,
unparseable, or incomplete fails `RegistryError { code: "invalid_pack" }` here
rather than producing a half-loaded registry: the manifest is what names the
pack in every descriptor's provenance, so there is nothing useful to do without
it. An unsafe `flows` or `skills` entry fails the same way, naming the entry.

`warnings` holds one `unknown_pack_key` per manifest key outside `name`,
`version`, `flows`, `skills`, and `requires`. Spread this result into an
`Installed` and add `origin` to carry them: a misspelled `requires` would
otherwise disable the compatibility gate in silence.

### Pack.sources

```ts
const sources: (
  pack: Installed,
  path: Path.Path
) => Effect.Effect<ReadonlyArray<Descriptor.Source>, RegistryError, FileSystem.FileSystem>
```

The registry sources one pack contributes, in manifest order. Every `flows` and
`skills` path becomes a path-named source with `confinementRoot` set to the
pack root. Discovery uses the same pipeline as project directories. `source`
carries `pack:<name>`, which is what a warning about a pack file reads back.

Lexical containment is always enforced. The pack root's real path must resolve,
or `sources` fails `invalid_pack`. A source must resolve inside it or not exist
yet (`NotFound`); any other `realPath` failure is refused. The defense
is repeated here because callers may construct an `Installed` value without
decoding a manifest first. Discovery repeats the real-path check for the
source root, every descended directory, and every selected entry file. Nested
directory and entry-file symlink escapes produce `outside_root` and contribute
no descriptor for body loading or executable catalog import. Links to other
locations inside the pack remain eligible. This is a discovery-time check,
not a sandbox for module imports or protection against concurrent filesystem
changes.

### Pack.checkCompatible, Pack.compatible

```ts
const compatible: (range: string, runtimeVersion: string) => boolean

const checkCompatible: (
  pack: Installed,
  path: Path.Path,
  runtimeVersion: string
) => Effect.Effect<void, RegistryError>
```

Whether a runtime version satisfies a pack's declared range. The supported
grammar is `*`, inclusive hyphen ranges, and whitespace-separated conjunctions
of bare, `=`, `>=`, `>`, `<=`, `<`, `^`, and `~` comparators. Whitespace may
separate an operator from its version. Versions have one to three numeric
components. As in npm, a partial version covers its omitted components: `1.2`
and `=1.2` accept any `1.2.x`, `>1.2` starts at `1.3.0`, `<=1.2` ends before
`1.3.0`, and `>=1.2` and `<1.2` read `1.2.0`. `x` components, `*` components,
and `||` unions are unreadable; only a standalone `*` is accepted.

`^` allows everything up to the next bump of the left-most non-zero field, so
`^1.2.0` accepts `1.9.0`, `^0.2.3` accepts `0.2.9` and refuses `0.9.0`, and
`^0.0.3` accepts only `0.0.3`. An omitted field is not pinned, so `^1` accepts
any `1.x`, `^0` any `0.x`, and `^0.0` any `0.0.x`. `~` pins the minor when it is
written, so `~1.2.0` accepts `1.2.9` and refuses `1.3.0`, while `~1` accepts
any `1.x`.

Prerelease and build suffixes are ignored on both sides, so a `1.0.0-rc.4`
runtime satisfies a range written against `1.0.0`. A pack's compatibility
question is about the release line, and comparing the prerelease tag as well
would refuse every release candidate from a range written against its own
release.

An unreadable range returns `false` from `compatible`, and fails
`unreadable_pack_range` from `checkCompatible`; a readable but unsatisfied one
fails `incompatible_pack`. The two codes are separate so an operator can tell a
dialect this runtime cannot parse from a pack that genuinely needs a newer one.
A pack with no `requires` passes. Both failures name the pack's manifest
through the `Path` service the caller passes, which is the one `Pack.read` and
`Pack.sources` use.

### Pack.digest and Pack.File

```ts
interface File {
  readonly path: string
  readonly contents: string
}

const digest: (manifest: Manifest, files: ReadonlyArray<File>) => string
```

The content address of one pack, as a lock file records it. The digest covers
the manifest and every file the caller measured, each by its own content hash
under a validated pack-relative path.

Entries are ordered by path and then by content digest, so no input ordering
can change the result. Two installs of the same bytes therefore produce the same
digest whatever order the files were read in, and editing one flow body changes
it. Duplicate paths are retained rather than collapsed.

File contents are UTF-8 text; measuring binary resources is outside this
contract, and measuring the files at all is the caller's job. An unsafe path
throws a `TypeError`.

### Pack.attribute

```ts
const attribute: (descriptor: FlowDescriptor, pack: Installed) => FlowDescriptor
```

Stamps a descriptor's `Provenance.pack` with the pack that supplied it, so a
catalog entry says which pack it came from.

### Pack.merge

```ts
const merge: (scans: ReadonlyArray<Scan>) => {
  readonly entries: ReadonlyArray<FlowDescriptor>
  readonly warnings: ReadonlyArray<DiscoveryWarning>
}
```

Merges scanned packs into one descriptor set, local packs first, each group
keeping the caller's own order. Every kept entry is stamped by `attribute`.

A name defined by more than one pack keeps the highest-precedence definition
and reports a `shadowed` warning naming both packs and versions, so an operator
can see which pack lost and why rather than discovering it from a flow that
behaves unexpectedly. A name one pack defines twice, for example under both
`flows` and `skills`, keeps that pack's first definition and reports a
`duplicate_name` warning naming the pack and the kept path.

## RegistryError

Typed failures, shaped after `effect`'s `PlatformError`. Codes are a stable
public contract: callers branch on them and interfaces map them to
remediation. A code is never repurposed; a new one is added.

### RegistryError.DiscoveryError

```ts
class DiscoveryError {
  readonly _tag: "flows/registry/DiscoveryError"
  readonly code: "root_missing" | "read_failed" | "invalid_root" | "unknown"
  readonly module?: string
  readonly method?: string
  readonly path?: string
  readonly message: string
  readonly cause?: unknown
}
```

A failure while discovering entries in one registry source.

### RegistryError.RegistryError

```ts
class RegistryError {
  readonly _tag: "flows/registry/RegistryError"
  readonly code:
    | "not_found"
    | "system_collision"
    | "body_unavailable"
    | "execution_changed"
    | "not_prompt_flow"
    | "invalid_input"
    | "invalid_pack"
    | "incompatible_pack"
    | "unreadable_pack_range"
    | "unknown"
  readonly module?: string
  readonly method?: string
  readonly path?: string
  readonly message: string
  readonly cause?: unknown
}
```

A failure while constructing, looking up, loading, or rendering a registry
entry.

Both errors carry `module` and `method`, the operation that raised them, and
carry the offending `path` as a field rather than only inside the prose message
whenever the failure is about a file. A `DiscoveryError` always names its source
root; a `RegistryError` names no path for `not_found`, `system_collision`,
`not_prompt_flow`, and `invalid_input`, which are about a name or an input
rather than a file. Each code, with
its fields, its cause, and its fix, is in
[Troubleshooting](./troubleshooting.md).

### RegistryError.RegistryFailure

```ts
type RegistryFailure = DiscoveryError | RegistryError
```

Every failure the registry layer is allowed to surface.

### RegistryError.discoveryError, RegistryError.registryError

```ts
const discoveryError: (options: {
  readonly code: DiscoveryErrorCode
  readonly module?: string | undefined
  readonly method: string
  readonly path?: string | undefined
  readonly description?: string | undefined
  readonly cause?: unknown
}) => DiscoveryError

const registryError: (options: {
  readonly code: RegistryErrorCode
  readonly module?: string | undefined
  readonly method: string
  readonly path?: string | undefined
  readonly description?: string | undefined
  readonly cause?: unknown
}) => RegistryError
```

The constructors. Each formats `message` as
`<code>: <module>.<method>: <description>`, so every failure reads the same way
whether a caller prints the message or branches on the fields. `module`
defaults to `Discovery` and `Registry` respectively.

## LoadGuard

```ts
import * as LoadGuard from "@smthrs/registry/LoadGuard"
import * as NodeLoadGuard from "@smthrs/registry/node/NodeLoadGuard"

class LoadGuard extends Context.Service<LoadGuard, {
  readonly protect: (root: string) => Effect.Effect<void, LoadGuardError>
  readonly permit: (file: string) => Effect.Effect<void, LoadGuardError, Scope.Scope>
}>()("flows/registry/LoadGuard") {}

class UnmeasuredLoadError { readonly path: string; readonly root: string; readonly message: string }
class LoadGuardError { readonly path: string; readonly message: string; readonly cause?: unknown }

NodeLoadGuard.layer: Layer.Layer<never>
NodeLoadGuard.layerWith(register: RegisterHooks | undefined): Layer.Layer<never>
```

The run-time half of a module flow's pin. Discovery measures every module an
entry reaches through a specifier it can read. A load whose target is computed
names its file only when it runs, so the host decides it there.

`Executable.fromDescriptor` reads the service optionally. With it, and with the
default loader, a flow whose closure records a `computed` load is admitted, and
before its entry is imported the loader calls `protect` with the flow's source
root: the directory discovery scanned for it (`<project>/.smithers/flows` for a
project flow, the scanned root of a pack or skill library otherwise). The loader
names each measured copy it writes with `permit`, for as long as the copy
exists. From then on the guard decides every module load on that thread by the
real path of the file the load resolved to:

| The load resolves to                         | Decision                                            |
| -------------------------------------------- | --------------------------------------------------- |
| A measured copy the loader wrote             | Loads.                                              |
| Any other file under a protected source root | Refused with `UnmeasuredLoadError` naming the file. |
| A path through `node_modules` under the root | Refused the same way; nothing measured it.          |
| Any file outside every protected source root | Loads with the host's authority.                    |

The second row includes the original of a measured module: its live bytes are
not the bytes that were measured, so it runs only as its copy, through a static
import. The last row is what lets a flow load code from the repository it works
on, including the repository that holds the flow: its packages, its compiler,
its linters and its bundler configuration are the material the run operates on,
in the same trust class as an installed package. Keep code that belongs to the
flow under the source root and import it statically, so that it is measured.
Keep installed packages outside the source root: a `node_modules` directory
beneath it is committed beside the flow and is not part of the measured closure,
so it could change after approval under the same execution digest.

The decision never reads the text that named the file. A `..` segment, an
absolute path, a `file:` URL with a query, or a symbolic link that leads back
inside a protected root reaches the same real path and the same refusal. A
symbolic link beside the flow that names a file outside the root is that outside
file. The refusal is thrown from the `import()` or `require()` call that asked
for the file, so a run that makes one fails with it.

A flow directory, or a directory of one of its measured modules, that is a
symbolic link out of the source root is refused before anything is imported:
its copies would run at a real path the guard does not hold.

`NodeLoadGuard.layer` implements the service with a synchronous `node:module`
resolve hook, which Node consults for `import`, `import()`, `require()`,
`require.resolve()`, `import.meta.resolve()` and every loader `createRequire`
returns. It registers the hook when the first root is protected. What it holds
belongs to the process: every layer built in the process shares it, and a root
stays held after the layer that protected it closes, because the code of a
loaded flow can still run. `protect` fails with `LoadGuardError` when the root
cannot be resolved, and when the runtime accepts the hook and does not call it.
On a runtime without `registerHooks` (Bun, Node before 22.15) the layer provides
no service and the refusal stands. A host that passes its own `Options.load`
keeps the refusal too: the guard can name only the copies the default loader
writes. For the same reason, once a root is held, a flow under it that such a
loader imports from its original path is refused at run time.

The guard is not a sandbox. It does not hold code that reads a file and
evaluates its text (`eval`, `new Function`, `node:vm`), code that loads a native
addon with `process.dlopen`, code that installs module hooks of its own, or a
worker thread or child process the flow starts, which has its own module system. The code that does any of these is in the
measured source an approver reviews. A module evaluated before its root was
protected can be returned from the host's module cache without a new decision.

## ExecutionSnapshot

`makeFileSystem({ root, store? })` and `layerFileSystem({ root, store? })` require
`FileSystem`, `Path`, and `Crypto`. The service captures those dependencies. By
default, blobs live in `.flows/objects` and atomic manifest indexes live in
`.flows/executions/<executionDigest>.json`.

`pin(executable)` persists its verified `source` at first admission. Merely
discovering or loading a catalog does not pin it. `descriptor(digest)` recovers
the approved metadata; `restore(digest)` returns that descriptor, entry path,
entry bytes, and the complete source module map including compiled source and
static import links. Both verify the manifest and project lockfile identity.
A closure record without a digest names no module, so a snapshot holds none for
it: a flow that computes a load is restored under the same `LoadGuard` rule as
its live source.

`roots(digests)` returns manifest and source blob addresses for nonterminal
executions. Lockfile drift does not remove these roots. Missing or corrupt
snapshots remain typed failures. `ExecutionSnapshotError.code` is `missing`,
`corrupt`, `lockfile_changed`, or `unavailable`.

Lockfiles removed during a read are measured as absent. Index read failures other
than absence report `unavailable` and retain the platform cause; malformed bytes
and identity failures report `corrupt`. Diagnostic messages omit host error details.

When the filesystem snapshot index is absent, `indexMissing` is `true`.
Source loading retains its original typed refusal in this case. A missing blob
behind an existing index retains the snapshot recovery diagnostic.

The manifest pins project source, while installed workspace packages remain
host code. Run the host from a pinned checkout.
