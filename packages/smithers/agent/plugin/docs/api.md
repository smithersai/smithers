---
title: "API reference"
description: "Every export of @smthrs/plugin: the plugin and hook declarations, the Kernel, Plugins, Resolve, and Config modules, the PluginError codes, and the published limits."
---

Import the declarations from the root and the four stateful modules either as
namespaces from the root or from their own subpaths:

```ts
import { engineHooks, type FlowsPlugin, make, PluginError } from "@smthrs/plugin"
import * as Config from "@smthrs/plugin/Config"
import * as Kernel from "@smthrs/plugin/Kernel"
import * as Plugins from "@smthrs/plugin/Plugins"
import * as Resolve from "@smthrs/plugin/Resolve"
```

Every function that can refuse returns `Effect<A, PluginError>`, except
`Config.merge` and `Config.deepFreeze`, which are synchronous and throw a
`PluginError`.

## Example

```ts
import { Kernel, make } from "@smthrs/plugin"
import * as Effect from "effect/Effect"

const editor = make({
  name: "flows-plugin-editor",
  hooks: { config: () => Effect.succeed({ editor: { readOnly: false } }) }
})
const kernel = await Effect.runPromise(Kernel.make([editor], {}, { target: "harness" }))
console.log(kernel.config) // { editor: { readOnly: false } }
```

## Root exports

| Export                                                                   | Kind               | Summary                                                               |
| ------------------------------------------------------------------------ | ------------------ | --------------------------------------------------------------------- |
| `FlowsHooks`                                                             | interface          | The augmentable hook catalog. Declares `config` and `configResolved`. |
| `Apply`, `FlowsPlugin`, `PluginInput`, `make`                            | from `Plugin`      | The plugin record and its constructor.                                |
| Hook kinds and type-level helpers, `engineHooks`, `handlerOf`, `orderOf` | from `Hooks`       | The hook surface.                                                     |
| `PluginErrorCode`, `PluginError`                                         | from `PluginError` | The single typed failure.                                             |
| `Config`, `Kernel`, `Plugins`, `Resolve`                                 | namespaces         | The four modules.                                                     |
| `Manifest`, `Load`, `Contribution`, `JsonSchema`, `Host`                 | namespaces         | Plugin manifests, the loader, and the host contract.                  |
| `Bind`, `When`, `Keys`                                                   | namespaces         | The binding, `when` and key grammars.                                 |

### FlowsHooks

```ts
interface FlowsHooks {
  readonly config: WaterfallHook<(config: FlowsConfig) => Effect.Effect<Partial<FlowsConfig> | void, any, never>>
  readonly configResolved: ParallelHook<(config: ResolvedConfig) => Effect.Effect<void, any, never>>
}
```

Declared in the entry point so that `declare module "@smthrs/plugin"` can
augment it. Open for augmentation, closed for dispatch: the kernel dispatches
only the config lifecycle, and a host supplies and dispatches its own catalog
over the same augmented interface.

Both startup hooks are context-free. `Kernel.make` runs them before any plugin
layer is built and supplies no services of its own, so no externally supplied
service is available during startup. A handler that needs one provides it
inside the hook with `Effect.provide`. A plugin literal whose `config` hook
requires a service fails to compile against `FlowsHooks`; a host whose startup
hooks do require services declares a separate hook interface, and
`Kernel.make<H>` then carries the requirement as `Kernel.StartupContext<H>`.

## Plugin

```ts
type Apply = "engine" | "harness" | ((config: FlowsConfig) => boolean)

interface FlowsPlugin<H = FlowsHooks> {
  readonly name: string
  readonly version?: string | undefined
  readonly enforce?: "pre" | "post" | undefined
  readonly apply?: Apply | undefined
  readonly layer?: Layer.Layer<never, any, any> | undefined
  readonly hooks?: Partial<H> | undefined
}

type PluginInput<H = FlowsHooks> =
  | FlowsPlugin<H>
  | false
  | null
  | undefined
  | ReadonlyArray<PluginInput<H>>

const make: <H = FlowsHooks>(plugin: FlowsPlugin<H>) => FlowsPlugin<H>
```

| Field     | Meaning                                                                                                                                                                             |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`    | Required and unique among selected plugins. Compared as an exact Unicode string, at most 256 UTF-16 code units, never empty or whitespace only. Convention: `flows-plugin-<thing>`. |
| `version` | Semantic identity folded into sealed cache keys. Required when the host declares a `cacheEnvironment`; refused as empty or malformed text.                                          |
| `enforce` | Ordering group. Omitted means normal.                                                                                                                                               |
| `apply`   | Conditional inclusion. A literal names the host target; a predicate receives the pre-resolution configuration and returns a boolean.                                                |
| `layer`   | Services this plugin contributes to the composition. Must be an Effect `Layer`.                                                                                                     |
| `hooks`   | Typed hook entries. Only keys declared in `H` compile, and only names in the host's runtime catalog resolve.                                                                        |

`make` is an identity function that pins a plugin literal to `FlowsPlugin<H>`,
so an excess or misspelled hook key fails at the definition site.
`PluginInput` accepts falsy entries and arrays nested up to
`maximumPluginDepth`, which is what makes a preset an ordinary function that
returns plugins.

## Hooks

```ts
type HookKind = "sequential" | "parallel" | "first" | "waterfall"

interface HookObject<F> {
  readonly order?: "pre" | "post" | undefined
  readonly handler: F
}

type HookEntry<K extends HookKind, F> = (F | HookObject<F>) & HookMeta<K, F>

type SequentialHook<F> = HookEntry<"sequential", F>
type ParallelHook<F> = HookEntry<"parallel", F>
type FirstHook<F> = HookEntry<"first", F>
type WaterfallHook<F> = HookEntry<"waterfall", F>
```

`HookMeta<K, F>` is a phantom carrier: it records the kind and the handler type
in the type system and adds nothing at runtime. A hook entry is either the bare
handler or the `{ order, handler }` object; `undefined` and `null` are refused.

Type-level helpers, used by the dispatcher's signatures and available to hosts:

| Helper             | Extracts                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `KindOf<T>`        | The declared kind of a hook entry type.                                                                                |
| `HandlerOf<T>`     | The handler function type.                                                                                             |
| `KeysOfKind<H, K>` | The hook names of kind `K` in interface `H`.                                                                           |
| `ArgsOf<T>`        | The positional argument tuple the handler accepts.                                                                     |
| `ReturnOf<T>`      | The Effect the handler returns.                                                                                        |
| `SuccessOf<T>`     | That Effect's success value.                                                                                           |
| `ContextOf<T>`     | That Effect's required context.                                                                                        |
| `HookCatalog<H>`   | The runtime catalog for `H`: a name declared in `H` must carry the kind its type declares; other names admit any kind. |

Values:

```ts
const engineHooks: Readonly<{ readonly config: "waterfall"; readonly configResolved: "parallel" }>
const handlerOf: (entry: unknown) => (...args: Array<any>) => unknown
const orderOf: (entry: unknown) => "pre" | "post" | undefined
```

`engineHooks` is the frozen runtime catalog for the shared configuration hooks,
and the catalog `Resolve.resolve` checks against when a host supplies none.
Spread it into your own catalog to keep the config lifecycle available.
`handlerOf` and `orderOf` normalize either hook entry form.

## Kernel

```ts
interface Kernel<H = FlowsHooks> {
  readonly plugins: Plugins.Service<H>
  readonly config: ResolvedConfig
  readonly layer: Layer.Layer<any, PluginError, any>
  readonly observerErrors: ReadonlyArray<PluginError>
}

type ConfigContext<H> = ContextOf<H["config"]>
type StartupContext<H> = ConfigContext<H> | ContextOf<H["configResolved"]>

const make: <H = FlowsHooks>(
  input: PluginInput<NoInfer<H>>,
  config?: FlowsConfig,
  options?: Omit<Resolve.Options<NoInfer<H>>, "config">
) => Effect.Effect<Kernel<H>, PluginError, StartupContext<H>>

const runConfig: <H = FlowsHooks>(
  plugins: Plugins.Service<H>,
  config: FlowsConfig
) => Effect.Effect<ResolvedConfig, PluginError, ConfigContext<H>>
```

`StartupContext<H>` is `never` for `FlowsHooks`, whose startup hooks are
context-free, so `Kernel.make([...])` runs with `Effect.runPromise` as is. For a
separate hook interface whose `config` or `configResolved` handlers require
services, the requirement is the startup Effect's context and the caller
provides it before running; the kernel never supplies startup services itself.

`make` performs startup in this order:

1. Snapshot the positional `config`.
2. Resolve the plugin list against `options`.
3. Run the `config` waterfall, deep-merging each returned patch.
4. Decode and freeze the result into a `ResolvedConfig`.
5. Run `configResolved` observers in parallel, collecting their failures into
   `observerErrors` rather than failing.
6. Merge the selected plugins' layers, left to right in resolved order.

The positional `config` is the kernel's only pre-resolution configuration
source. `Options.config` is excluded from the options type so a caller cannot
declare a second one, and a `config` key smuggled past the type fails at
runtime with `invalid_plugin` at `$options.config`, the same refusal an
unknown option key gets. `runConfig` exposes step 3 and step 4 on their own, for a
host that resolved its plugin list separately. Before dispatching the first
hook, it validates and copies the supplied config into a detached, recursively
frozen snapshot. Invalid or accessor-bearing input fails with `config_invalid`
before any hook runs, without executing accessors. The final waterfall result
is admitted again through `Config.resolve`.

`observerErrors` is a return value, not a log: a `configResolved` failure never
fails startup, so a host that ignores the array cannot tell a working observer
from a broken one.

## Plugins

```ts
interface Service<H = FlowsHooks> {
  readonly resolved: Resolved<H>
  readonly handlers: (hook: string) => ReadonlyArray<HandlerRecord>

  readonly sequential: <K extends KeysOfKind<H, "sequential">>(
    hook: K,
    ...args: ArgsOf<H[K]>
  ) => Effect.Effect<ReadonlyArray<SuccessOf<H[K]>>, PluginError, ContextOf<H[K]>>

  readonly parallel: <K extends KeysOfKind<H, "parallel">>(
    hook: K,
    ...args: ArgsOf<H[K]>
  ) => Effect.Effect<ReadonlyArray<PluginError>, never, ContextOf<H[K]>>

  readonly first: <K extends KeysOfKind<H, "first">>(
    hook: K,
    ...args: ArgsOf<H[K]>
  ) => Effect.Effect<SuccessOf<H[K]>, PluginError, ContextOf<H[K]>>

  readonly waterfall: <K extends KeysOfKind<H, "waterfall">>(
    hook: K,
    initial: ArgsOf<H[K]>[0],
    merge: (previous: ArgsOf<H[K]>[0], patch: Exclude<SuccessOf<H[K]>, void>) => ArgsOf<H[K]>[0]
  ) => Effect.Effect<ArgsOf<H[K]>[0], PluginError, ContextOf<H[K]>>
}

const make: <H = FlowsHooks>(resolved: Resolved<H>) => Service<H>
const makeNoop: <H = FlowsHooks>() => Service<H>

class Plugins extends Context.Service<Plugins, Service>()("flows/plugin/Plugins") {}
const layer: (resolved: Resolved) => Layer.Layer<Plugins>
const layerNoop: Layer.Layer<Plugins>
```

Dispatch semantics, one row per kind:

| Method       | Runs                                                      | Returns                                                                | On handler failure                                                               |
| ------------ | --------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `sequential` | Every handler, in resolved order, one at a time.          | Each handler's success value, in resolved order.                       | Fails the caller with `hook_failed` and stops.                                   |
| `parallel`   | Every handler, bounded by `Resolved.parallelConcurrency`. | The failures, in resolved handler order. Success values are discarded. | Never fails the caller.                                                          |
| `first`      | Handlers in order until one returns `Option.some`.        | That `Option`, or `Option.none()`.                                     | Fails with `hook_failed`; a non-`Option` value fails with `invalid_hook_result`. |
| `waterfall`  | Every handler, threading the merged value.                | The final value.                                                       | Fails with `hook_failed` and stops.                                              |

Every method first compares its kind with the runtime catalog the resolution
admitted (`Resolved.kinds`). A hook the catalog declares with a different kind
is refused before any handler runs: `sequential`, `first`, and `waterfall` fail
with `hook_kind_mismatch`, and `parallel` returns that one error. A hook name
absent from the catalog dispatches nothing, unless a hand-built `Resolved`
registered handlers under it; those are refused the same way, because no kind
was declared for them. The typed signatures make the mismatch unreachable
without a cast; the runtime check covers the cast.

Handlers must return an Effect. Synchronous throws, Effect failures and defects,
non-Effect results (including `undefined`, scalars, and Promises), and an Effect
still running after `Resolved.handlerTimeout` milliseconds become `hook_failed`
with the plugin and hook names, so a stalled startup hook fails or is reported
by `Kernel.make` instead of hanging it. Non-Effect error messages include
the result's JavaScript `typeof`. Parallel dispatch collects these errors and
continues running sibling observers, including with `parallelConcurrency: 1`.
`Kernel.make` succeeds and reports them in `observerErrors`. Sequential dispatch
fails with the attributed error and skips later handlers.

A waterfall handler whose Effect succeeds with `undefined` leaves the value
unchanged: the merge function is not called. A merge that throws a `PluginError` keeps that
error's code and path and gains the handler's attribution; a merge that throws
anything else becomes `config_invalid` attributed to the handler.

Cancellation is fiber interruption through scope closure. Nothing threads an
`AbortSignal`. Interrupting a dispatch interrupts the handler in flight, runs
its finalizers, and skips the handlers that had not started.

The `Plugins` service tag, `layer`, and `layerNoop` hold one dispatcher over the
process-wide augmented `FlowsHooks`. A host typed against a separate hook
interface holds its `Service<H>` directly and uses none of the three.

### Observability

The kernel records spans and counters through Effect's `Tracer` and `Metric`
services; a host exports them with its own telemetry layer. Attributes carry
plugin names, hook names, failure codes, refusal reasons and counts, never a
handler argument, a config value or a failure's `cause`.

| Span              | Around                             | Attributes                                                         |
| ----------------- | ---------------------------------- | ------------------------------------------------------------------ |
| `Plugins.hook`    | One handler run, timeout included. | `plugin.name`, `plugin.hook`; `error.code` when the handler fails. |
| `Plugins.resolve` | `Resolve.resolve`.                 | `error.code` when resolution fails.                                |
| `Plugins.load`    | `Load.load`.                       | `plugin.candidates`, `plugin.loaded`, `plugin.refused`.            |

| Counter                       | Attributes                                                        |
| ----------------------------- | ----------------------------------------------------------------- |
| `smithers_plugin_hook_runs`   | `hook`, `outcome`: `success` or a `PluginError` code.             |
| `smithers_plugin_resolutions` | `outcome`: `success` or a `PluginError` code.                     |
| `smithers_plugin_loads`       | `outcome`: `loaded` or a refusal reason, one count per candidate. |

A handler that outlives `handlerTimeout` ends its span with `error.code`
`hook_failed`. An interrupted handler ends its span and is not counted.

## Resolve

```ts
interface HandlerRecord {
  readonly plugin: string
  readonly hook: string
  readonly handler: (...args: Array<any>) => unknown
}

interface Resolved<H = FlowsHooks> {
  readonly plugins: ReadonlyArray<FlowsPlugin<H>>
  readonly handlers: ReadonlyMap<string, ReadonlyArray<HandlerRecord>>
  readonly kinds: Readonly<Record<string, HookKind>>
  readonly parallelConcurrency: number
  readonly handlerTimeout?: number | undefined
  readonly cacheEnvironment?: Action.CacheEnvironment | undefined
}

interface Options<H = FlowsHooks> {
  readonly config?: FlowsConfig | undefined
  readonly target?: "engine" | "harness" | undefined
  readonly hooks?: HookCatalog<H> | undefined
  readonly cacheEnvironment?: Action.CacheEnvironment | undefined
  readonly parallelConcurrency?: number | undefined
  readonly handlerTimeout?: number | undefined
}

const resolve: <H = FlowsHooks>(
  input: PluginInput<NoInfer<H>>,
  options?: Options<NoInfer<H>>,
  configOverride?: FlowsConfig
) => Effect.Effect<Resolved<H>, PluginError>

const layer: <H>(resolved: Resolved<H>) => Layer.Layer<any, PluginError, any>
```

| Option                | Default       | Meaning                                                                                                                                                                                                                                                                                                      |
| --------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `config`              | `{}`          | Pre-resolution configuration tested by `apply` predicates. `Kernel.make` supplies it positionally and omits this field. Supplying both `config` and `configOverride` fails with `invalid_plugin` at `$options.config`.                                                                                       |
| `target`              | `"engine"`    | The host whose literal `apply` selectors are active.                                                                                                                                                                                                                                                         |
| `hooks`               | `engineHooks` | The hook names and kinds this host recognizes, typed as `HookCatalog<H>`. The `unknown_hook` guard checks against it, the frozen copy is `Resolved.kinds`, and `config` or `configResolved` labelled with any kind but `waterfall` or `parallel` fails with `hook_kind_mismatch` at `$options.hooks.<name>`. |
| `cacheEnvironment`    | absent        | Complete composition identity for sealed activity keys. Requires a `version` on every selected plugin.                                                                                                                                                                                                       |
| `parallelConcurrency` | `16`          | Maximum observers run at once. A positive safe integer through 256.                                                                                                                                                                                                                                          |
| `handlerTimeout`      | `30000`       | Milliseconds one handler may run before it fails with `hook_failed`, attributed to its plugin and hook. A positive safe integer through 600,000. A hand-built `Resolved` without it gets the default.                                                                                                        |

`resolve` is once-only and everything it returns is a copy the kernel owns.
Plugin records and hook objects are snapshotted, handler records and ordered
arrays are frozen, and `handlers` is a read-only map facade with no `set`,
`delete`, or `clear`. Reflection is descriptor-only: accessors never execute,
exotic prototypes are refused, and a hostile proxy observes a bounded number of
traps whose results are copied rather than retained.

Order of the checks: options, flatten, validate every record, filter by `apply`,
check hook names against the catalog for selected plugins, reject duplicate
names, order, then decode the cache environment. Structure is validated before
filtering, so exclusion cannot hide a malformed plugin; catalog names are
checked after, so a shared preset carrying harness-only hooks still resolves
under an engine kernel.

Ordering follows Vite exactly. `enforce` sorts the plugin list once into pre,
normal, and post, stably within each group. The per-hook `order` then
re-partitions that list for one hook, so `{ order: "pre", handler }` runs ahead
of every normal-order handler even when its plugin is `enforce: "post"`. Ties
keep resolved plugin order.

`layer` merges every selected plugin's layer left to right, so an earlier
plugin's services are visible to a later plugin's layer, and the later plugin
wins when two provide the same tag. A layer that fails during acquisition
becomes `layer_failed` with the plugin's name. `layer` also seals
`Action.CurrentCacheEnvironment`: every plugin layer reads the declared
environment, or `undefined` when none was declared, and a plugin layer that
provides its own environment is overridden before the next plugin layer builds
and in the merged output.

### Limits

| Constant                     | Value   | Refusal                       |
| ---------------------------- | ------- | ----------------------------- |
| `maximumPlugins`             | 256     | `resource_limit`              |
| `maximumHandlers`            | 1,024   | `resource_limit`              |
| `maximumPluginInputNodes`    | 4,096   | `resource_limit`              |
| `maximumPluginDepth`         | 64      | `resource_limit`              |
| `maximumParallelConcurrency` | 256     | `resource_limit`              |
| `maximumHandlerTimeout`      | 600,000 | `resource_limit`              |
| `maximumPluginNameLength`    | 256     | `invalid_plugin`              |
| `defaultParallelConcurrency` | 16      | none, it is the default value |
| `defaultHandlerTimeout`      | 30,000  | none, it is the default value |

A `resource_limit` carries the path of the offending entry or preset array, and
the handler bound counts the handlers the kernel dispatches. Plugin, version,
and hook names are a separate check, not a budget: they are control-free,
well-formed strings within `maximumPluginNameLength` that are neither empty nor
entirely whitespace, and a name that is not fails with `invalid_plugin` at its
own path even when every budget is free.

## Config

```ts
const ConfigValue: Schema.Json
type ConfigValue = typeof ConfigValue.Type

const FlowsConfig: Schema.Codec<Readonly<Record<string, ConfigValue>>, unknown>
type FlowsConfig = typeof FlowsConfig.Type

const ResolvedConfig: typeof FlowsConfig
type ResolvedConfig = typeof ResolvedConfig.Type

const defaults: ResolvedConfig

const merge: (base: FlowsConfig, patch: unknown) => FlowsConfig
const deepFreeze: <A extends ConfigValue>(value: A) => A
const snapshot: (config: unknown) => Effect.Effect<FlowsConfig, PluginError>
const resolve: (config: unknown) => Effect.Effect<ResolvedConfig, PluginError>
```

| Export       | Behavior                                                                                                                                                                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defaults`   | The frozen empty configuration. Engine policy is deliberately not defaulted here.                                                                                                                                                                                         |
| `merge`      | Copies and deep-merges a patch over a base. Records merge key by key; every other JSON value replaces wholesale. Raw operands are admitted; unchanged snapshot subtrees are reused. Cached totals enforce result bounds. Throws `PluginError` with code `config_invalid`. |
| `deepFreeze` | Copies and recursively freezes one JSON value without retaining caller-owned objects. Throws `PluginError`.                                                                                                                                                               |
| `snapshot`   | Admits a raw pre-resolution configuration as an immutable snapshot.                                                                                                                                                                                                       |
| `resolve`    | Decodes the post-waterfall configuration into its final immutable form.                                                                                                                                                                                                   |

`FlowsConfig` and `ResolvedConfig` decode through the same admission contract as
`snapshot` and `resolve`. Decoding raw input detaches and recursively freezes it;
invalid input produces a schema error. `Schema.is` recognizes admitted snapshots,
not mutable JSON shapes. Encoding accepts admitted snapshots and returns their
JSON value. The TypeScript types remain read-only namespace maps.

Known snapshots can be reused by `snapshot`, `resolve`, and `merge`. Freezing an
object yourself does not establish admission. A merge copies each changed record
and retains unchanged frozen subtrees. It fully admits and detaches patch data,
including references to previous snapshots, so patches cannot introduce shared
references. Cached byte, member, node, and depth totals enforce result bounds.
Admission work scales with the initial tree plus patch data; copying changed
records also scales with their immediate key counts.

Configuration is a plugin-owned JSON namespace map. The root keys `engine`,
`retry`, `store`, and `plugins` are refused, because the kernel does not apply
those policies.

Refused with `config_invalid`, at the offending path, without executing user
accessors: cycles, repeated object references, sparse arrays, accessors, symbol
keys, exotic prototypes, non-finite numbers, unpaired surrogates, `undefined`
members, and the prototype-control keys `__proto__`, `constructor`, and
`prototype`. `undefined` is refused rather than dropped, so
`{ endpoint: undefined }` fails at `$.endpoint` instead of resolving to `{}`.
Omit the key, or write `null`.

### Limits

| Constant               | Value                   |
| ---------------------- | ----------------------- |
| `maximumConfigBytes`   | 1 MiB of encoded JSON   |
| `maximumConfigDepth`   | 64 container edges      |
| `maximumConfigMembers` | 4,096 aggregate members |
| `maximumConfigNodes`   | 8,192 aggregate values  |

Strings are limited to 64 KiB of encoded JSON and keys to 1 KiB.

## Cache identity

`Options.cacheEnvironment` is optional. Omitting it keeps sealed activity keys
local to the run and leaves plugin `version` optional. Supplying it requires the
complete `Action.CacheEnvironment` schema and a bounded, non-empty `version` on
every selected plugin.

Resolution copies and freezes every layer entry, capability record, and
capability array, then prepends each selected `name@version` in resolved order.
Both halves percent-escape `%` and then `@`, so the identity is injective:
`a@b` at version `c` and `a` at version `b@c` produce different layer entries
instead of one shared sealed identity. A scoped name reads as
`%40scope/name@1.0.0`. A versionless composition fails with
`cache_environment_invalid` instead of declaring an ambiguous cross-run
identity. Invalid or mutable caller data never reaches
`Action.CurrentCacheEnvironment`, and no plugin layer can declare or replace
it.

## PluginError

```ts
const PluginErrorCode: Schema.Literals<[
  "duplicate_name",
  "unknown_hook",
  "hook_kind_mismatch",
  "invalid_plugin",
  "apply_failed",
  "config_invalid",
  "cache_environment_invalid",
  "invalid_hook_result",
  "resource_limit",
  "hook_failed",
  "layer_failed"
]>
type PluginErrorCode = typeof PluginErrorCode.Type

class PluginError extends Schema.TaggedError<PluginError>()("flows/plugin/PluginError", {
  code: PluginErrorCode,
  message: Schema.String,
  plugin: Schema.optional(Schema.String),
  hook: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Unknown)
}) {}
```

Every startup and dispatch refusal uses this one error. `plugin` and `hook` are
attribution, `path` is a diagnostic dollar-path into the refused value, and
`cause` carries a failing handler's, layer's, or waterfall merge's original
failure. Match on `code`; the messages are prose.

`cause` is not redacted. It holds whatever the plugin failed or threw with,
which can include credentials or config values. Keep it in process for
diagnostics, and redact it before a host logs, persists, or transmits a
`PluginError`.

A dollar-path is not an RFC 6901 JSON Pointer: `$` is the input, `.config` an
identifier property, `[2]` an array index, and `["not an identifier"]` any other
key, JSON-quoted. So `$[2].hooks.config` is the third plugin's `config` entry
and `$options.parallelConcurrency` is an option.

| Code                        | Meaning                                                                        |
| --------------------------- | ------------------------------------------------------------------------------ |
| `duplicate_name`            | Two selected plugins have the same exact name.                                 |
| `unknown_hook`              | A plugin declares a hook absent from the host catalog.                         |
| `hook_kind_mismatch`        | A catalog kind disagrees with the kind the kernel or a dispatch method runs.   |
| `invalid_plugin`            | A plugin, preset, option, or hook entry has an invalid runtime shape.          |
| `apply_failed`              | An `apply` predicate threw. Its raw failure is not retained.                   |
| `config_invalid`            | Config is not bounded strict JSON or uses a reserved policy key.               |
| `cache_environment_invalid` | Cache identity is malformed or incomplete.                                     |
| `invalid_hook_result`       | A first hook returned a value other than `Option`.                             |
| `resource_limit`            | Preset, plugin, handler, or concurrency work exceeds a published bound.        |
| `hook_failed`               | A hook Effect failed, defected, threw synchronously, or returned a non-Effect. |
| `layer_failed`              | A validated plugin layer failed during acquisition.                            |

`configResolved` is a lossy observer boundary. Its failures do not fail kernel
startup; `Kernel.observerErrors` returns them for redacted logging by the host.
What to change for each code is in [Troubleshooting](./troubleshooting.md).

## Manifest

```ts
import * as Manifest from "@smthrs/plugin/Manifest"
```

| Export                                                                                                                                                      | Kind                        | Summary                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `Manifest` and `type Manifest`                                                                                                                              | schema                      | The whole `plugin.json` shape.                                                                                   |
| `PluginId`, `Qualified`, `FlowTag`, `Version`, `Range`, `Minimum`, `Capability`, `Title`, `Prose`, `When`, `RelativePath`, `JsonSchema`, `QueryRef`, `Args` | schemas                     | The field grammars.                                                                                              |
| `Event`, `Render`, `View`, `Slot`, `Command`, `Keybinding`, `Card`, `Setting`, `Trigger`, `Hook`, `Tap`, `ModelRole`, `Records`                             | schemas                     | One per contribution entry.                                                                                      |
| `Egress` and `type Egress`                                                                                                                                  | schema                      | The optional `egress` field: the `secrets` and `origins` a plugin's sandboxes may use, at most 64 each.          |
| `PLUGIN_API`                                                                                                                                                | `"1.0.0"`                   | The plugin API this loader implements; `requires.api` is a range over it.                                        |
| `RESERVED`                                                                                                                                                  | frozen array                | First segments only the core uses: `app chat repo run flow ui view system auth secret github issue plugin core`. |
| `decode(input: unknown)`                                                                                                                                    | `Effect<Manifest, Refusal>` | Admits parsed JSON, refusing `invalid` with the failing field's path.                                            |
| `parse(text: string)`                                                                                                                                       | `Effect<Manifest, Refusal>` | The byte limit, then `JSON.parse`, then `decode`.                                                                |

`decode` first copies the input as bounded, inert JSON, so an accessor never
runs and a proxy cannot change the value after admission. It then decodes with
`onExcessProperty: "error"`: an unknown field refuses, and so does a union entry
that carries both alternatives, such as a keybinding with `command` and
`event`. `$defs` keys follow JSON Schema convention (`Option`, `Note`) and may
start with a capital. A `FlowTag` is at most 256 characters. A refusal's path
uses identifiers of at most 64 characters and anonymous `[key:n]` segments
for other keys, so arbitrary key text is never echoed. `Args` keys follow the
field grammar: a letter or underscore, then letters, digits, underscores or
hyphens, at most 64 characters. In decode refusals, `n` is the path-segment
index; binding and schema walks use the object's entry index. A `RelativePath` (`flows`, `skills`, a `view` or `app`
render's `module`) is portable and stays inside the plugin root: `/`-separated
segments of letters, digits and `._@+-`, with no leading `/`, no empty, `.` or
`..` segment, no scheme and no backslash. A view's `path` is empty or such a
path of at most 128 characters, so `pathOf` always lands under the plugin's
own `/app/<plugin>/` or `/<owner>/<name>/-/<plugin>/`; two views of one plugin
with the same `scope` and `path` refuse `conflict`.

### Manifest limits

| Constant                 | Value  | Refused as |
| ------------------------ | ------ | ---------- |
| `maximumManifestBytes`   | 65,536 | `invalid`  |
| `maximumEntriesPerPoint` | 64     | `invalid`  |
| `maximumSchemaBytes`     | 16,384 | `invalid`  |
| `maximumDepth`           | 32     | `invalid`  |

## Load

```ts
import * as Load from "@smthrs/plugin/Load"

declare const load: (host: Load.HostFacts, candidates: ReadonlyArray<Load.Candidate>) => Effect.Effect<Load.Loaded>
```

`HostFacts` is what the host implements and knows: `api`, the `points` it
folds, its flow `catalog` (`FlowFacts`: `capabilities`, `minimum`,
`personOnly`, `system`, optional resolved `payload`), core query row schemas in
`queries`, `tierCap`, which capabilities each tier may declare, and optional
`slash`, the slash names its own commands hold: a plugin command naming one
refuses `conflict`. `loadablePoints` is the frozen list `views`, `slots`,
`commands`, `keybindings` and `flows`; its element type, `LoadablePoint`,
bounds `HostFacts.points`. The other seven `Contribution.Point` values are
reserved; a non-empty one refuses `unsupported_point` even if an untyped host
advertises it, with a detail naming the loader's loadable set. A
`Candidate` is a `tier`, an undecoded `manifest`, and the `flows` it owns as
`OwnedFlow` facts. `Loaded` is `{ contributions, refused }`.

`load` never fails. It decodes each candidate, checks `requires.api`, refuses
lower-tier holders of a shared id or owned flow tag (all holders if the highest
tier ties), orders the rest by `requires.plugins` (ties by tier then id),
then checks and folds each plugin against the host and the plugins before it.
A `uses` entry owned by another plugin requires that owner's id in
`requires.plugins`, independently of spelling or input order; otherwise it
refuses `missing_dependency` at `uses[n]`. Own flows and core catalog flows
need no plugin dependency. Tiers rank `built-in`, `repository`, then `personal`. A repository or personal
plugin owns only flow tags starting with its `<id>/` prefix. Collision refusals
name both plugins and their tiers. A candidate refused at decode or at
`requires.api` still holds its id: a plugin of the same or a lower tier sharing
it refuses `conflict` at `id`, so a built-in that stops loading never hands its
namespace to a repository or personal plugin. `maximumCandidates` (1,024) bounds
the candidates one call considers. Past it, candidates are kept by tier and then
input order; the rest refuse `invalid` with no `path` before their manifests are
decoded, and hold their ids the same way. Ordering is iterative, so a long
`requires.plugins` chain cannot overflow the call stack. Refusals are ordered by
plugin id. `maximumHeaderEntries` (6) bounds `shell.header` across all plugins. The checks and their reasons are listed in
[Plugin manifests](./concepts/manifests.md#what-the-loader-checks).

A plugin layer must have a callable `build`. Missing or non-callable builders
refuse `invalid_plugin` at admission; a builder that throws synchronously is
reported as `layer_failed` with the plugin's name, like any other build failure.

## Contribution

| Export                                               | Summary                                                                                                                        |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `Reason`                                             | The closed refusal reasons.                                                                                                    |
| `Refusal`                                            | `Schema.TaggedError` `"plugin/Refusal"`: `{ plugin?, reason, path?, detail }`. Carries only ids and bounded field identifiers. |
| `Tier`                                               | `"built-in" \| "repository" \| "personal"`.                                                                                    |
| `Point`                                              | The twelve-point vocabulary; only `Load.LoadablePoint` values load today.                                                      |
| `Contributions`, `empty`                             | `{ plugins, views, slots, commands, keybindings }`, folded; `empty` has none.                                                  |
| `Active`                                             | A loaded plugin: `id`, `version`, `title`, `tier`, `capabilities`, `uses`, `owns`.                                             |
| `View`, `Event`, `FlowEvent`, `LocalEvent`           | A view with its events; a flow event's `payload` is resolved and carries `personOnly`.                                         |
| `Slot`, `Command`                                    | The manifest entries plus `plugin` and `tier`.                                                                                 |
| `Keybinding`, `CommandKeybinding`, `EventKeybinding` | A binding with parsed `keys` and `when`; an event binding names its `view` and `personOnly`.                                   |

## JsonSchema

| Export                                           | Summary                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `resolve(schema, defs?, at?, shared?)`           | `Effect<Resolved, Refusal>`: admits the closed subset and inlines `#/$defs/<Name>` refs.                |
| `validate(resolved, value)`                      | `Option<string>`: the path of the first failing value (`$.note`), or none.                              |
| `properties(resolved)`                           | Every declared property name, `oneOf` and `anyOf` members included.                                     |
| `property(resolved, name)`, `at(resolved, path)` | The schema a property name, or a path of names and `items` indexes, reaches; undefined when undeclared. |
| `Resolved`, `TypeName`, `Json`                   | The resolved schema shape.                                                                              |
| `maximumBytes`, `maximumDepth`                   | 16,384 bytes, 32 levels.                                                                                |
| `budget()`, `Budget`, `maximumInlinedBytes`      | A `{ remaining }` count of inlined bytes several `resolve` calls share: 65,536 bytes.                   |

Only `title` and `description` may appear beside `$ref`. Each overrides the
definition's text for that use alone. For example,
`{ "$ref": "#/$defs/Note", "title": "Reply" }` keeps the description from
`Note`. A non-string label refuses `invalid` at the offending field.

`property` and `at` look in the schema's own `properties` and `items` first,
then in every `oneOf` and `anyOf` member. When several members declare the
step, the answer is an `anyOf` of their schemas, so a literal event arg or key
field is accepted when any declaring member admits it: `{ kind: "b" }` loads
against a payload discriminated on `kind`, and `{ kind: "c" }` refuses
`invalid`.

The admitted keywords are `type`, `properties`, `required`,
`additionalProperties` (boolean only), `items` (one schema), `enum`, `const`,
`minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, `maxItems`,
`oneOf`, `anyOf`, `title`, `description`, `default` and `$ref`.
Anything else, a URL ref, an unknown ref or a ref cycle refuses
`schema_unresolved`. `pattern` is outside the subset: the host would run a
plugin's regular expression on arbitrary text, and a backtracking one such as
`^(a+)+$` hangs it. A `password` format, `writeOnly: true`, or a property named
like a secret (`secret`, `password`, `token`, `credential`) refuses
`secret_field`.

## Host

| Export                                           | Summary                                                                                |
| ------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `PluginHost`                                     | The interface and its `Context.Service` key `"@smthrs/plugin/PluginHost"`.             |
| `PluginRefused`, `RefusedReason`                 | `Schema.TaggedError` `"plugin/PluginRefused"`: `{ plugin, reason, detail }`.           |
| `Live<R>`                                        | `{ current, subscribe }`, a framework-free live source.                                |
| `ItemRef`, `EventRef`, `Dispatched`, `Delivered` | `{ query, key, params? }`, `{ view, name }`, `{ runId, settled }`, `{ name, fields }`. |
| `QueryParams`                                    | `Readonly<Record<string, string>>`: what a query that takes parameters is asked for.   |
| `Settled`                                        | Schema: `{ _tag: "Done" }` or `{ _tag: "Failed", code }`, how a run ended.             |
| `PluginTab<Q, A>`                                | `{ queries, actions }`, what a tab layer gives its components.                         |
| `Repository`, `Rendered<T>`                      | `{ owner, name }`; a component's props: `{ tab, repository? }`.                        |
| `pathOf(view, repository?)`                      | A view's path; none for a `repository` view without one.                               |

```ts
export interface PluginHost {
  readonly query: <R>(name: string, params?: QueryParams) => Effect.Effect<Live<R>, PluginRefused>
  readonly select: (item: ItemRef) => Effect.Effect<void, PluginRefused>
  readonly propose: (event: EventRef, fields: unknown) => Effect.Effect<void, PluginRefused>
  readonly dispatch: (event: EventRef, fields: unknown) => Effect.Effect<Dispatched, PluginRefused>
  readonly open: (view: string, repository?: Repository) => Effect.Effect<void>
  readonly events: (view: string) => Stream.Stream<Delivered>
}
```

`query` answers a declared query's rows. A query that takes parameters, such
as the documents of the repository a view is scoped to, reads them from
`params` (`{ repo: "owner/name" }`); one that takes none ignores them. A
parameter it needs that is missing or malformed is refused `invalid_fields`.
`select` names the same `params` in its `ItemRef`, so the host's action strip
finds the row in the query as the view asked for it.

A `repository` view shows on one repository's page. The host passes that
repository to the view's component (`Rendered.repository`) and to a
`repo.tabs` slot entry, and `open` takes it: without one, opening a
`repository` view does nothing, as `pathOf` has no path for it.

`events` is the declared local events of a view the host's keymap delivered, in
order; person-only events are never delivered. `dispatch` of a person-only
event is refused `person_only`: the host's action strip owns it.

`dispatch` answers once the run started. Its `settled` waits for the run's end:
`Done`, or `Failed` with the failure's stable code (a refusal's `code`, else
its kind), never its message, so a view can say a run failed, why, and offer to
run it again.

## Bind, When and Keys

| Export                               | Summary                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `Bind.references(args, at?)`         | `Result<ReadonlyArray<Reference>, Refusal>`: every `$item`, `$event` and `$key` reference, refusing `invalid` outside the grammar.    |
| `Bind.bind(args, scope)`             | `Result<Record<string, unknown>, string>`: fills references from `{ item, event, key? }`; a missing value fails naming the reference. |
| `When.parse(text)`                   | `Result<When, string>`: `view == <id>`, `item.<field>`, `focus.input`, `!`, `&&`.                                                     |
| `When.evaluate(when, context)`       | Whether the condition holds for `{ view?, item?, focusInput }`.                                                                       |
| `When.view(when)`, `When.always`     | The view a condition requires; the empty condition.                                                                                   |
| `Keys.parse(text)`                   | `Result<Keys, string>`: one or two strokes, `mod+ctrl+alt+shift+<key>`.                                                               |
| `Keys.match(keys, pressed, { mac })` | `{ matched, partial, index? }` for `KeyboardEvent`-shaped presses; `index` is a `digit`'s value less one.                             |

## Related packages

The shipped hook catalog is the Smithers agent loop in
[`@smthrs/agent`](/api/agent), which augments `FlowsHooks` with three
waterfalls. `Action.CacheEnvironment` comes from
[`@smthrs/flow`](/api/flow). The other runtime dependency,
[`@smthrs/canonical`](/api/canonical), supplies immutable catalog maps and
bounded JSON admission; [`@smthrs/registry`](/api/registry) supplies the
`Pack.checkCompatible` range grammar the loader checks `requires` with.
