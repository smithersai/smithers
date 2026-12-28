# Smithers repository targets

Private build defaults and AI review rules used by this repository’s `PACKAGE.ts` files. This package is not published. Applications using Smithers should declare their own targets with `@smthrs/targets`.

| Export                           | What it declares                                                                                                                                                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BuildAndCheckTypeScriptPackage` | Build ESM and CommonJS, typecheck tests, run the suite with Vitest and Bun, benchmarks, ESLint, dprint, a README check, and the circular dependency script; expose documentation files as a file group. Defaults use this repository’s scripts, `eslint.jsdoc.js` and `eslint.invariants.js`. |
| `CircularImports`                | Fail on a cycle of run-time imports among the package's own `.ts` and `.vibe` modules. See [Circular imports](#circular-imports).                                                                                                   |
| `ReviewTagsMigrationsAndKeys`    | Ask Codex to check module-path tags, reject compatibility aliases, require new migrations for stored schema changes, and require an explanation for changed step, cache, or run keys.                                              |
| `ReviewDocsAgainstCode`          | Ask Codex to compare changed public APIs with the package's `README.md`, `docs/*.md`, and `docs/reference/*.md`.                                                                                                                   |
| `ReviewJsdocAgainstCode`         | Ask Codex to compare changed exports with their documented behavior, errors, defaults, and `@since` version.                                                                                                                       |
| `ImportRules`                    | Check the package's sources against declared import and call rules, each with a `because`, without a model. See [Import rules](#import-rules).                                                                                     |
| `JevRules`                       | Ask Jev one yes-or-no question per judgment rule about each covered file. See [Jev rules](#jev-rules).                                                                                                                            |
| `SdkRules`                       | Declare Will's SDK-wide rules for one SDK package: its `importRules` and `jevRules`, from one shared definition. See [SDK rules](#sdk-rules).                                                                                     |

The review functions declare `LlmLint` targets. They run under `smthrs review`, compare against `origin/main` by default, and run on the `codex` engine with `gpt-6-luna`. Every macro requires `cwd`, the package directory its default globs resolve against; a workspace-wide review passes `"."` with `//`-rooted globs. Pass `engine` and `model` together to run another engine, for example `{ engine: "claude", model: "claude-opus-5" }`; `model` alone names another Codex tier. They do not modify files. The shared prompt and review helper live in `src/ReviewLint.ts` and each rubric lives in the module named after its macro; the build defaults live in `src/BuildAndCheckTypeScriptPackage.ts`.

`ReviewDocsAgainstCode({ cwd })` selects the package's `README.md`, `docs/*.md`, and `docs/reference/*.md`. Those are the sources `apps/site` builds the package's API reference page from, so the default declares no input in another package and `//:targetIndex` sees no package crossing. Pass `context` to replace the set or opt into specific concept and guide sections. The featured root review uses package READMEs, site concepts, and selected runtime and build API references. Context expands across `PACKAGE.ts` boundaries, must match at least one file when declared, and must fit LlmLint's 512-file and 2 MiB aggregate limits. Each file is limited to 1 MiB. Regression tests check the default and root selections against the workspace files.

Root development dependencies make this package available to repository declarations. Published packages must not depend on it or re-export it.

`BuildAndCheckTypeScriptPackage` accepts `testTimeoutMs` for a package whose complete test process needs a different outer deadline. The default remains 20 minutes. This option preserves the selected suite, its per-case deadlines, and its aggregate coverage thresholds.

`BuildAndCheckTypeScriptPackage` uses `sources` for `lib`, `check`, `test`, `bunTest`, `bench`, `lint`, and `circular`. The `entry` option feeds `lib` alone and defaults to `src/index.ts`. The distribution's entry file and declaration take their name from it, so a package that moves its sources declares both options.

Use `tests` to narrow the suite Vitest runs. For example, you can exclude `test/faults/**` and still typecheck those files. The `testSources` glob defaults to `test/**/*.{ts,vibe}`, feeds `check`, and contributes to the cache keys for `test`, `bunTest`, `bench`, and `lint`. The `fmt` target declares the entire package as input and lets `dprintConfig` select the files to format.

The default globs name VibeLang `.vibe` files beside `.ts` ones, `src/**/*.{ts,vibe}`, `test/**/*.test.{ts,vibe}`, and `test/**/*.{ts,vibe}`, so every target reads a package's `.vibe` modules and `test` is keyed on them. `check` runs `vibelang`, which checks TypeScript and VibeLang together. The package's `vitest.config.ts` runs the `vibelang-vite` plugin, which compiles the `.vibe` files the suite loads.

Use `testData` for inputs a suite reads alongside its source files. Strings are globs such as `"test/fixtures/*.mjs"`. Use `Smithers.file("//docs/shared.md")` for an exact file and `Smithers.pnpmWorkspace("//pnpm-workspace.yaml")` when a test reads workspace membership and manifests. Changes to those inputs invalidate the test result. Leave out `testData` for suites with no extra files.

Use `testDeps` for prerequisites specific to the tests. A package-owned `testProgram` receives these dependencies just like the Vitest and Bun runners. The package library and type check keep their own inputs.

`pnpm --filter @smthrs/repo-targets test` enforces 100% V8 coverage across `src/**`. Both required CI package selections reach its declared Vitest target, `//packages/repo-targets:test`. The suite checks the actual CLI discovery result and the target's runner configuration, so a declared test script alone cannot satisfy that contract.

The repository contracts also check runtime dependency declarations, both lockfiles,
reviewed public export additions and the test-pin register. Publication exports,
bin entries and `files` patterns determine whether source needs runtime dependencies,
including shipped test helpers, their relative support imports and executables
outside `src/`. Embedded packages retain their own dependency ownership. Lockfile parity
compares the root manifest, workspace membership, overrides and patches as well as
member dependencies. Repository input discovery uses filesystem globs; loading
declarations does not invoke version control. CI conformance rejects multi-line
target commands, and the coverage-ignore inventory includes every source extension
that the broad coverage denominator measures. Decision-queue source
snapshots are displayed data; their imports do not become maintainer-site runtime
dependencies. The private repository-view and terminal-frame packages retain their
Bun coverage gates and source exports. Published workspace references resolve to
their sibling's exact version before release packing stages a package outside the
workspace.

Presentation installation runs in freezable V8 realms with the real guarded React
renderer. Subprocess coverage maps the emitted realm modules back to their source;
installation, renderer refusals and reload deadlines remain subject to the 100% gate.

## Library distributions

The shared library builder retains package `imports` in the CommonJS boundary.
External targets stay unchanged; `./src/` and `./dist/cjs/` targets address emitted
files in that branch, including its declarations. Other relative targets fail
the build because the nested boundary cannot resolve files outside its package.

Native hosts pass `commonJsPlatform: "node"` to retain `import.meta.url`,
`dirname` and `resolve` through the shared Node CommonJS metadata shim. The CLI's
CommonJS compiler uses that same shim. Other libraries keep the neutral build
and can bundle their CommonJS output for browsers without Node imports.

The private Effect adapter builder keeps Effect external and emits one shared ESM
adapter closure with CommonJS forwarding modules. WebSocket declarations preserve
the pinned `ws` import entry through an ESM declaration bridge when CommonJS
cannot star-re-export its `export =` entry. The bridge is recorded in the adapter
output hashes, and the contract checks real sockets and consumers in both
`Node20` and `NodeNext` resolution modes.

## Circular imports

`CircularImports({ cwd, sources })` declares the `test`-kind `NodeTest` target that `BuildAndCheckTypeScriptPackage` emits as `circular`; a package that declares its targets by hand calls it directly. Every package runs the one guard, `scripts/circular.mjs` in this package, and its `circular` package script runs the same file, for example `node ../repo-targets/scripts/circular.mjs` from `packages/errors`.

The guard reads the module graph the VibeLang compiler resolves for the package's `tsconfig.json`: `projectImports` from `vibelang/project` lists the program and every import its files write, each with the file it resolved to, without type-checking. `.vibe` modules, and `.ts` modules that import them, are therefore in the graph, with the compiler's own resolution of `.vibe` specifiers and package exports. An import is an edge when it loads at run time, which `src/ImportAnalysis.ts` decides from the importing file's syntax: `import type`, `export type`, `import()` types and imports whose every reference is type-only are not edges. Files under `node_modules` and in nested packages are not nodes, so a cycle is one package's own. madge finds the cycles. The target keys on `sources`, `tsconfig.json`, and the guard's modules.

On a cycle the guard prints one line per cycle and exits 1:

```text
Circular dependencies found: 1
  src/SmithersError.vibe > src/ErrorCode.ts > src/SmithersError.vibe
```

It exits 2 with the compiler's diagnostics when the compiler cannot read the project, such as for an unknown compiler option, and when `tsconfig.json` lists no file of the package, as one that holds only `references` does.

## Import rules

`ImportRules({ cwd, rules })` declares one `test`-kind `NodeTest` target that fails when a source in the package at `cwd` breaks a rule. A package declares it in its own `PACKAGE.ts`:

```ts
import type { ImportRule } from "@smthrs/repo-targets"
import { ImportRules } from "@smthrs/repo-targets"
import { Smithers } from "@smthrs/targets"

const importRules: ReadonlyArray<ImportRule> = [
  {
    kind: "forbid",
    files: ["src/**/*.tsx"],
    modules: ["effect", "effect/**"],
    because: "Components render; the state machine runs Effect. See \"State (flux)\" in apps/mvp/AGENTS.md."
  }
]

export const Package = Smithers.Package({ targets: { importRules: ImportRules({ cwd: "apps/mvp", rules: importRules }) } })
```

Run it with `pnpm exec smithers-build test '//apps/mvp:importRules'`; `ci` plans it too. Its key covers every source the check reads, the checking modules, the lockfile and the installed parsers, and a green verdict is reused only after a run confined to those inputs. A directory under `cwd` with its own `PACKAGE.ts` and no `package.json` is still checked, so the target reads its sources through a file group.

For `forbid` and `forbidNames`, `normalizeRelative: true` makes module globs
also match a relative reference's normalized source-relative path, rooted at `/`.
The default `false` matches only the written specifier.
This lets `**/apps/**` match paths containing a directory named `apps` at any
source depth, including specifiers with redundant `./` or `../` segments. Reports retain the written
specifier.

`forbidHostModules` uses the AST import analysis and Node’s builtin registry, including bare names such as `stream/web`, plus every `node:` and `bun:` specifier and `bun`. `SdkRules` applies it to library and app-library sources; host and component roles are exempt. See [host boundaries](docs/host-boundaries.md).

Generated VibeLang declarations (`*.d.vibe.ts`) are excluded from ImportRules source discovery. Their compiler-added imports do not describe authored dependencies; `.vibe` sources and authored `.d.ts` declarations remain checked.

Every rule takes:

| Field | Type | Meaning |
| --- | --- | --- |
| `kind` | `"forbid"`, `"forbidNames"`, `"rootImportsOnly"`, `"forbidCalls"` or `"forbidHostModules"` | What the rule checks. |
| `because` | `string`, required | Why, naming the `AGENTS.md` rule that governs it. Every violation prints it. |
| `files` | `ReadonlyArray<string>`, optional | Package-relative globs of the sources the rule reads, matched with `node:path` `matchesGlob`: `*` stops at `/`, `**` crosses it. Default: every source. Each rule must cover at least one source. |
| `except` | `ReadonlyArray<string>`, optional | Package-relative paths, not globs, of sources that break the rule today and that it lets through. A listed source that does not break the rule, or that the rule does not read, is a violation too, so the list only shrinks. |
| `allowTypeOnly` | `boolean`, optional, not on `forbidCalls` | Let through a reference that loads nothing at runtime: `import type`, `export type`, a `type` modifier on a named element, or an `import()` type. Default `false`: type-only imports count. `import { type A } from "x"` still counts as importing `x`, because `verbatimModuleSyntax` keeps it. |

| Kind | Field | Fails on |
| --- | --- | --- |
| `forbid` | `modules`: specifier globs (`effect` is the root, `effect/*` one level, `effect/**` every subpath) | A static import, a re-export, `import x = require()`, `import()` (with or without import attributes), a `require()` or an `import()` type of a matching module. A `require()` is any call or constructor that loads the module its first string argument names: `require`, `module.require`, `process.getBuiltinModule`, and the function `createRequire` returns. |
| `forbidHostModules` | none | A parsed import of a Node builtin or a Node/Bun module scheme. |
| `forbidNames` | `modules`, and `names`: exported names matched exactly | A named import or re-export of a name, a default import (`default`), a member read through a namespace or default binding (`React.useState`, `React["useState"]`, `const { useState } = React`), or any `import()` or `require()`. Also any use that takes the module's exports without naming them, since the rule cannot see which it takes: `export *`, or a binding passed on or indexed by a variable. |
| `rootImportsOnly` | `packages`: package-name globs, such as `@smthrs/*` | A specifier naming a subpath of a matching package, such as `@smthrs/model/ModelError`. |
| `forbidCalls` | `callees`: callee texts matched exactly, such as `Model.stream`, or `*.<member>`, such as `*.route`, either with required leading arguments, such as `*.spyOn(Date)`; `includeReferences`: optional boolean, default `false` | A call whose callee reads as an exact entry, or ends in an entry's `<member>` whatever the receiver. With `includeReferences: true`, also a matching identifier, member read, destructured property or named import. See [Callees](#callees). |

### Modules named at run time

Each kind reads a module that `import()` or `require()` names with text the check can work out: a string, or strings joined with `+` or a template, where any part may be a `const` of the same file. `const name = "effect"; await import(name)` breaks a `forbid` on `effect`.

No kind reports any other computed module, such as `import(pathToFileURL(path).href)` or `import(name)` where `name` is a parameter. The check does not see it, so it passes. A rule cannot refuse these: a program that loads the file a user names has no string to write. The browser gate (`browser/browser-check.mjs`) refuses them in the entry points it bundles.

### Callees

A `forbidCalls` rule reads each call's callee as text, with parentheses, `as`, `satisfies`, `!` and `?.` removed. A string key reads as a member, a receiver that is a call ends in `()`, and any other receiver, such as an `await` or a computed key, reads as `(…)`:

| Source | Callee | `page.route` | `*.route` |
| --- | --- | --- | --- |
| `page.route(url, handler)` | `page.route` | fails | fails |
| `page?.route(url, handler)`, `page["route"](url, handler)` | `page.route` | fails | fails |
| `tab.page.route(url, handler)` | `tab.page.route` | passes | fails |
| `page.context().route(url, handler)` | `page.context().route` | passes | fails |
| `(await browser.newContext()).route(url, handler)` | `(…).route` | passes | fails |
| `router.routes()`, `reroute()`, `route()` | `router.routes`, `reroute`, `route` | passes | passes |

An exact entry matches only its own text, so `page.route` misses `tab.page.route`. Use `*.<member>` when a member name belongs to one API, as Playwright's `route` does; a `*` anywhere else is refused. When it does not, require the arguments that make the call the forbidden one: `*.spyOn(Date)` fails `vi.spyOn(Date, "now")` and passes `vi.spyOn(console, "warn")`, and `*.spyOn(globalThis, "setTimeout")` fails that timer alone. A required argument is a dotted name or a double-quoted string, compared as text, so an alias of `Date` passes. By default both forms check calls only: neither sees a callee reached through destructuring, as in `const { route } = page; route(url, handler)`, and an exact entry does not see `const model = yield* Model.Model; model.stream(request)`, an alias or a parameter.

Set `includeReferences: true` to reject taking the function before it can be passed as a callback or assigned to an alias. This checks identifiers (`program.pipe(runPromise)`), member reads (`program.pipe(Effect.runPromise)`, `const run = Effect.runSync`), destructuring (`const { runFork } = Effect`), and value imports (`import { runPromise as run } from "effect/Effect"`). A named import matches as `<module>.<export>`, so `*.runPromise` catches both the original name and an alias. Known destructured names remain checked beside rest properties or computed keys. Type-only named imports remain allowed. Diagnostics say `references` for a function value and `calls` for a call; a call's callee is reported once. The SDK's `effect.boundary-only` rule enables this for all six runner names in TypeScript and VibeLang, including VibeLang's implicit runner globals. `Effect.runPromiseWith(context)(program)` remains allowed.

A source is a `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` or VibeLang `.vibe` file under `cwd`, outside `node_modules`, `dist`, `coverage`, `target`, `tmp`, `test-results`, `playwright-report`, any dot-directory, and any nested directory with its own `package.json`. Before parsing, the check refuses every rule covering no source, reporting its zero-based index, kind, patterns and reason. An omitted `files` is reported as `["**/*"]`. There is no empty-scope exception.

Each source is parsed once in `src/ImportAnalysis.ts` and the parsers under `src/internal/`, which the repository's dependency-boundary gate and circular-import guard share. TypeScript sources use the TypeScript compiler API; `.vibe` sources use `parseESTree` from `vibelang/eslint`, preserving authored type references. A string or comment that mentions an import is not one.

Source consumers of `ImportAnalysis` receive its parser declaration through a
source reference. They do not need to include this package's ambient declaration
files in their own TypeScript project configuration.

The target runs `scripts/import-rules.mjs <cwd> '<rules JSON>'` in `cwd`. On a violation it prints one line per violation to stderr and exits 1:

```text
ImportRules failed in apps/mvp: 1 violation of 5 rules over 69 source files.

- apps/mvp/src/AppContext.tsx:1 imports "effect" (forbid). A component renders state and dispatches actions; ...
```

With none it prints `ImportRules passed in <cwd>: <n> rules over <n> source files.` and exits 0. Invalid rules and empty rule scopes exit 2.

Rules that hold for every package, such as the ban on substitute durable runtimes, belong to the repository-wide dependency-boundary gate (`contracts/check-dependency-boundaries.mjs`), not to an `ImportRules` default: that gate also covers packages with no `PACKAGE.ts`.

## Jev rules

`JevRules({ cwd, rules })` declares one `JevLint` target (from `@smthrs/targets`) for the rules no parser can check, such as "no hand-rolled retries". Each rule names its `id` from the package's rules catalog, the `files` it covers (package-relative globs, or `//`-rooted ones; `//:targetIndex` refuses a glob whose files all belong to another package), `lookFor` (a question about one file, phrased so that yes means the file breaks the rule), `violation` and `compliant` (what yes and no mean), and an optional `severity`, `error` by default:

```ts
import { JevRules } from "@smthrs/repo-targets"

const jevRules = JevRules({
  cwd: "apps/mvp",
  threshold: 0.7,
  rules: [{
    id: "durable.no-hand-rolled-durability",
    files: ["worker/!(*.test).ts"],
    lookFor: "Does this file implement its own retry loop, sweep or background job?",
    violation: "The file hand-rolls durability the flow engine owns.",
    compliant: "The file has no retry loop, sweep or background job of its own."
  }]
})
```

The macro anchors each glob at `cwd` and passes `threshold` (JevLint's default is 0.8), `failOn`, `summary` and `featured` through. The target joins `lint` but is manual, so `//...` never plans it; name its label, with `AI_GATEWAY_API_KEY` set: `smithers-build lint '//apps/mvp:jevRules'`. The executor must provide `JevReviewLive` from `@smthrs/targets/JevLint`. `apps/mvp/PACKAGE.ts` declares the app's rules and each SDK package declares the SDK-wide ones through [`SdkRules`](#sdk-rules); `apps/mvp/docs/rules.md` is their catalog.

## SDK rules

`SdkRules({ cwd, role, tests?, knownDeepImports?, knownClockMocks? })` declares Will's SDK-wide rules for the package at `cwd` and returns two targets: `importRules`, an `ImportRules` target, and `jevRules`, a `JevRules` target with a threshold of 0.7. The rule text lives once, in `src/SdkRules.ts`; every SDK package lists both targets in its own `PACKAGE.ts`, so every glob stays inside that package:

```ts
import { SdkRules } from "@smthrs/repo-targets"

const { importRules, jevRules } = SdkRules({ cwd: "packages/effect-electric", role: "library" })
```

`role` decides which rules hold:

| Role          | For                                                                                       | Rules it drops                                                                   |
| ------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `library`     | A platform-neutral, Effect-first library meant for any app                                | none                                                                             |
| `app-library` | A platform-neutral library that holds the Smithers app's contracts, such as `@smthrs/rpc` | `sdk.generic-libraries`                                                          |
| `host`        | A `@smthrs/platform-*` package                                                            | `sdk.platform-neutral`                                                           |
| `components`  | `@smthrs/ui`, which renders React                                                         | everything but `sdk.root-imports-only`, `sdk.no-dead-code`, `test.no-mocks-of-our-code` and `test.behavioral` |

`importRules` forbids host modules in `src/` (`sdk.platform-neutral`), a deep import of a Smithers package in `src/` or `examples/` (`sdk.root-imports-only`), running an Effect in `src/` (`effect.boundary-only`), and global clock replacements in tests (`test.no-mocks-of-our-code`). All roles enforce the test rule: inject an Effect `Clock` or `TestClock` for controlled time and a faulty Effect service for failures. The rule rejects a spy on `Date`, `performance` or a global timer (`setTimeout`, `setInterval`, `setImmediate`), whatever happens to the spy afterwards; `spyOn().mockReturnValue`; `useFakeTimers`; `setSystemTime`; and `stubGlobal` of any of those names. It reads Vitest's, Bun's and Jest's spellings: `vi.`, `jest.` and the functions `bun:test` exports. It does not read `node:test`'s `mock.timers` or an alias of `Date`. `jevRules` asks the judgment half of those rules, plus `effect.wrap-every-library`, `sdk.generic-libraries`, `obs.content-free`, `sdk.no-dead-code` (advisory) and `test.behavioral`, about the `.ts`, `.tsx` and `.vibe` modules in `src/` and the package's tests (`test/**/*.test.ts` and `test/**/*.test.vibe`, or `tests`). `knownDeepImports: { packages, because }` names the `@smthrs/*` packages whose subpaths a package still imports, and why; the `because` joins the rule's message. `@smthrs/model-host` (the CLI's command catalog) and `@smthrs/rpc` (its runtime-free canonical imports) declare one. `knownClockMocks: { files, because }` names the test files that still replace the clock, and why, and a file that stops doing so fails the rule until it leaves the list. `@smthrs/ui` and `@smthrs/repo-view` declare one, because their components read the clock themselves.

## Failure contracts

Every macro returns its target declarations synchronously. Calling one never runs a review, a build, or a tool; the executor runs the emitted targets later, when a verb such as `smthrs review` or `ci` plans them.

Declaration-time rejections happen while `PACKAGE.ts` loads:

- TypeScript rejects a call without `cwd`, and a review whose `engine` is not `codex` but names no `model`.
- `ImportRules` throws a `TypeError` naming the rule for an empty rule list, an unknown `kind` or key, a missing or blank `because`, an empty list, a `files` glob that is absolute or leaves the package, an `except` entry that is a glob or does either, a `callees` entry with a misplaced `*` or an argument that is neither a name nor a double-quoted string, or a non-boolean `allowTypeOnly`; and for a `cwd` that is empty, absolute or leaves the workspace.
- `BuildAndCheckTypeScriptPackage` throws a `TypeError` for `testParts` with `testProgram`, which would drop the parts, and for `benchHosts` with `benchProgram`.
- `SdkRules` throws a `TypeError` for a `knownDeepImports` with no package, a name outside `@smthrs/`, or a blank `because`, for a `knownClockMocks` with no file or a blank `because`, and for any `cwd` `ImportRules` or `JevRules` refuses.
- `JevRules` throws a `TypeError` for a `cwd` that is empty, absolute or leaves the workspace. `JevLint` then refuses an empty rule list, a repeated or malformed rule id, a blank question or criterion, and a threshold outside 0.5 to 0.99.
- The emitted target's constructor validates its attributes and throws an `Error` reading `<target> declaration at <site> is invalid: <reason>`. Examples: an empty review `model`, an `engine` outside LlmLint's engine set, or a non-integer `testTimeoutMs`.

Execution failures belong to the emitted targets. The [`@smthrs/targets` error table](../smithers/build/targets/docs/reference/targets.md#errors) documents each one:

- Review targets fail with `smithers-build/ModelCliMissing` when the engine CLI, `codex` by default, is not on the host. It names the `engine` and the `executable`.
- Review targets fail with `smithers-build/LlmReviewError` when a round fails in the `diff`, `read`, `review`, or `parse` phase.
- Review targets fail with `smithers-build/FindingsError` when a finding meets the threshold: `error` for `ReviewTagsMigrationsAndKeys`, `warning` for `ReviewDocsAgainstCode` and `ReviewJsdocAgainstCode`. The error carries every finding.
- `BuildAndCheckTypeScriptPackage` targets fail with `smithers-build/ExecError` when a tool such as `tsc`, Vitest, ESLint, dprint, or the circular-import guard fails, and its `docs` target fails with `smithers-build/DocsParityError`.
- `ImportRules` targets fail with `smithers-build/ExecError` when a source breaks a rule (exit 1) or the program refuses its arguments (exit 2).
- `JevRules` targets fail with `smithers-build/FindingsError` when a finding meets `failOn`, and with `smithers-build/LlmReviewError` when `AI_GATEWAY_API_KEY` is missing, a rule matches no file, a file cannot be read, or Jev fails or leaves a question unanswered.

## Bun tests in this repository

`BuildAndCheckTypeScriptPackage` returns a `bunTest` target that runs the
package's suite under Bun. Packages that must NOT declare a Bun test target,
and why:

- `database`, `engine-store`, `flows`, `journal`, `kernel`, `plan`,
  `run-store`, `step-cache`, `sync`, `time-travel`, and `examples`: Bun's
  `node:sqlite` binds the host SQLite, built with
  `SQLITE_OMIT_LOAD_EXTENSION`, which the sqlite layer requires. This
  exclusion is a contract, not a limitation: rc.0 does not run the durable
  engine under Bun, and `NodeDatabase.layer` refuses to open a database
  when `process.versions.bun` is set (`unsupported_runtime`, exclusion
  X-18). A Bun target for any of those suites would assert the refusal,
  not durable execution.
- `jj`: `NodeJjClassification` expects spawn failures to classify as
  `unknown`; Bun's `child_process` error shape classifies as
  `not_installed`.
- `platform-node`: the Node host contract suite asserts Node-host behavior
  and is not expected to pass on Bun.

## Tests that read source

A test that lists `*.ts` files skips a module converted to VibeLang and
passes without checking it; one that reads `x.ts` by name fails once the
module is `x.vibe`. Such tests import `test-utils/source-readers.mjs`:

- `sourcesUnder(directory, skip)` lists every `.ts`, `.tsx`, `.vibe` and
  `.vibex` source, without declaration files or `node_modules`.
- `modulePath(path)` resolves a module by its `.ts` name to the file that
  holds it (`vibelang/source`'s `resolveSource`).
- `sourceText(path)` is the module as written, for a test that looks for
  text: a string literal or a call it names.
- `typeScriptOf(path)` is the module in TypeScript, for a test that walks a
  TypeScript syntax tree: a `.vibe` module reads as VibeLang's TypeScript
  projection (`vibelang --ts-projection`), where `try e` is
  `(yield* $run(e))` and `export effect function f` is a function.

Give each such test a case that reads a `.vibe` module and its `.ts` twin
and finds the same facts; `apps/mvp/tests/fixtures/source-readers` holds a
pair. A test that needs types inside a `.vibe` body has no VibeLang API yet:
the projection imports `vibelang-ts-mapper/prelude`, which VibeLang does not
ship, so a local in a body types as `any`.

## Hosted CI shards

The workspace graph is one `test` job with `shards: 9`. Each of its nine
machines plans every package selection in `ci/shards.ts` and runs
`ci --shard <index>/9 --timings packages/repo-targets/ci/timings.json`.
Smithers assigns targets by measured duration and counts each shared
dependency once per machine. A dependency another shard owns runs again
unless the cache replays it.

The graph can schedule individual test files. For labels containing
`#test/`, take the maximum rounded `durationMs` with status `ran` across
the Linux result archives from runs 52062012628 and 52068428624. Read
`__run_*.json` in each `smthrs-results-test-*-1` artifact. Cache hits
measure replay time and must be excluded. Keep the aggregate timings for
package jobs, which run each suite as a whole and exclude the per-file
weights to avoid counting the same work twice.

The package suites lane assigns every package to one of nine jobs.
`GithubCiGen.balanceShards` uses longest-first scheduling with lexical ties. A
package weighs its measured workspace-lane work (every target) plus its
package-lane work (its tests); `additionalPatterns` keeps each job in one graph
plan. Nonrecursive `//package:*` selections preserve manual, exclusive and host
filtering; prerequisites can run in more than one job. Coverage and known-red
handling remain the package's own gates.
A package whose test is an exclusive suite of parts is selected label by label
instead, leaving out its exclusive targets; the package suites lane names only
its test labels.

`ci/timings.json` records the maximum completed per-target duration from run
40929998769's `smthrs-results-test-0-1/__run_8.json` and run 41088937554's
Ubuntu/macOS package logs. The cell-comparison offline target also has a local Linux/Node 26.5.0 observation; `sources` retains its revision, exact command, elapsed milliseconds and successful exit. Download the artifact with `gh run download` and
read the named jobs' logs with `gh api repos/smithersai/smithers/actions/jobs/<id>/logs`.
For each label retain the maximum `durationMs`, logged `ran`/`failed` elapsed
value, or an unfinished target's observed elapsed time at cancellation. The
`censored` records retain those lower bounds and their timestamps; service
lifetimes are excluded. Failed targets count. The unmeasured labels are manual Jev gates, excluded by wildcard
selection. New unmeasured targets fail the contract until evidence is added.
The fifteen targets added later (`//packages/fuzz:*`, `//packages/lemmascript:test`
and eight others) come from release dry run 43208913043, job 131160235998
(ubuntu-latest), which ran the whole `//packages/...` graph.

`//packages/smithers:*` alone holds 31.3 measured target-minutes (29.9 of
tests), so it fills one bin; the other eight hold 27.7–30.4 target-minutes each
before two-slot execution, 22.9–25.6 of them tests. `test/CiShards.test.ts`
rejects missing/duplicate package ownership, a bin of several package roots above
48 target-minutes, any bin above 60 target-minutes, or a spread above three
target-minutes. The conservative bound covers every measured kind; bins of several
roots also have a 48-minute test ceiling, and tests have a four-minute spread.
A spread compares every bin, unless the heaviest bin holds a single package
root: no split can lighten that bin, so the bound then compares the others.
Each measure finds its own heaviest bin.
These are workload bounds, not a hosted wall-time proof: setup, contention, dependency
repetition and future suite growth still need a hosted run. The workspace job has a
90-minute timeout. Package jobs have 60 minutes, or 90 when they own
`//packages/ci:testReplay`, `//packages/ci:testCli` or
`//packages/smithers/build/build-cli:*`. The intended wall time is about
35 minutes including setup. Release retains its complete workspace aggregate.
