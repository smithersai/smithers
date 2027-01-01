/**
 * Portable Blood compiler adapter. Keep observations separate from pre-dispatch
 * evidence so replaying a trace cannot leak the outcome into that test's score.
 *
 * @since 1.0.0
 */

import * as Schema from "effect/Schema"
import { type CandidateTarget, PendingChange } from "./Contract.ts"

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const text = Schema.NonEmptyString
const flag = Schema.Boolean
const path = text.check(Schema.makeFilter((value) =>
  !/^(-|[a-z]:)/i.test(value) && !value.includes("\\") &&
  !Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
  value.split("/").every((part) => part !== "" && part !== "." && part !== "..")
))
/**
 * Check whether the compiler can take this path as a source target.
 * @category validation
 * @since 1.0.0
 */
export const bloodSource = (file: string) => file.endsWith(".blood") && !/(^|\/)(package|workspace)\.blood$/.test(file)
const source = path.check(Schema.makeFilter(bloodSource))
const definition = {
  name: text,
  file: source,
  kind: text,
  visibility: Schema.String,
  exprs: count,
  cc: count,
  callers: count,
  callees: count,
  wrapper: flag
}
const binding = Schema.Struct({
  ...definition,
  needs: flag,
  fails: flag,
  mutates: flag,
  moves: flag,
  views: flag,
  ensures: flag,
  requires: flag
})
const event = Schema.Struct({
  step: count,
  kind: Schema.Literals(["Step", "Call", "Return", "Branch", "Other"]),
  symbol: Schema.String,
  block: Schema.Int.check(Schema.isGreaterThanOrEqualTo(-1))
})
// Machine profiles can include host paths, checksums, assembly and sampled stacks.
// Import selected counters only. Entry-level wall time is never a test duration.
const profile = Schema.Struct({
  schema: Schema.Literal("blood.profile.v1"),
  ok: Schema.Literal(true),
  exit_code: Schema.Literal(0),
  target: Schema.Struct({
    entry: text,
    head: text,
    emit_hash: text,
    triple: text,
    cpu: text,
    build_mode: text
  }),
  summary: Schema.NullOr(Schema.Struct({
    runs: count,
    wall_ns: count,
    rss_bytes: count,
    binary_bytes: count,
    heap_allocs: count,
    heap_bytes: count,
    buffer_copies: count,
    load_elevated: flag
  })),
  static_census: Schema.NullOr(Schema.Struct({
    objects_scanned: count,
    objects_total: count,
    total_fns: count,
    total_insns: count,
    total_calls: count,
    total_branches: count,
    trap_calls: count
  })),
  hot: Schema.Array(
    Schema.Struct({ fn_name: text, size_bytes: count, frame_bytes: count, spills: count, traps: count })
  )
})
const compatible = (data: typeof profile.Type, head: string, compiler: string, triple: string) =>
  data.target.triple === triple && data.target.head.length >= 8 && head.startsWith(data.target.head) &&
  data.target.emit_hash.length >= 8 && compiler.startsWith(data.target.emit_hash) &&
  (data.summary !== null || data.static_census !== null)

const trace = Schema.Struct({
  target: text,
  cone: text,
  tier: text,
  engine: text,
  stop: text,
  passed: flag,
  steps: count,
  events: count,
  truncated: flag,
  history: Schema.Array(event)
})

/**
 * Versioned public interchange format shared with the native Blood package.
 * @category schemas
 * @since 1.0.0
 */
export const BloodEvidence = Schema.Struct({
  schema: Schema.Literal("smithers.blood.v1"),
  head: text,
  compilerHash: text,
  triple: text,
  change: PendingChange,
  definitions: Schema.Array(binding),
  traces: Schema.Array(trace),
  profile: Schema.optionalKey(Schema.NullOr(profile))
}).check(Schema.makeFilter(({ change, traces, profile, head, compilerHash, triple }) => {
  const ids = new Set(change.candidates.map((test) => test.target))
  return ids.size === change.candidates.length && Schema.is(count)(change.at) && change.files.every(Schema.is(path)) &&
    change.candidates.every((test) =>
      test.rule === "blood:test" && test.impact?.unitGranularity && test.impact.importDistance === test.graphDistance &&
      (!test.impact.hasOpenImport || test.mandatory === true)
    ) &&
    new Set(traces.map((run) => run.target)).size === traces.length &&
    traces.every((run) =>
      ids.has(run.target) && run.events >= run.history.length && run.truncated === (run.events > run.history.length)
    ) &&
    (!profile || compatible(profile, head, compilerHash, triple))
}))

/**
 * A decoded Blood evidence bundle.
 * @category models
 * @since 1.0.0
 */
export type BloodEvidence = typeof BloodEvidence.Type

const observation = Schema.Struct({
  engine: text,
  stop: text,
  steps: count,
  events: count,
  history: Schema.Array(Schema.Struct({ step: count, kind: Schema.Unknown, symbol: Schema.String }))
})
const choice = Schema.Struct({
  name: text,
  path: source,
  id: text,
  depth: count,
  refusal: Schema.Literal(""),
  cone: Schema.String,
  tier: Schema.String,
  engine: Schema.String,
  observation: Schema.optionalKey(Schema.NullOr(observation))
})
const report = Schema.Struct({
  head: text,
  evaluated: text,
  compiler_hash: text,
  target: text,
  scope: text,
  trace: flag,
  listing: flag,
  choices: Schema.Array(choice),
  listed: count,
  picked: count,
  executed: count,
  refused: Schema.Literal(0),
  refusals: Schema.Tuple([]),
  skipped: Schema.Literal(0),
  omitted: Schema.Literal(0),
  ok: flag,
  exit_code: Schema.Literals([0, 1])
})
const request = {
  commit: text,
  at: count,
  changed: Schema.Array(path)
}
// Blood includes downloaded dependencies from the host package cache. Drop
// those before retaining workspace definitions and never export absolute paths.
const cached = Schema.Struct({ module: text.check(Schema.isStartingWith(".blood/pkgs/")) })
const local = Schema.Struct({ ...definition, sig: Schema.String })
const input = Schema.Struct({
  ...request,
  check: Schema.Struct({ ok: Schema.Literal(true), head: text, evaluated: text }),
  map: Schema.Struct({
    skipped: Schema.Literal(0),
    outline: Schema.Array(Schema.Union([cached, local]))
  }),
  listing: report,
  reaching: Schema.optionalKey(Schema.NullOr(report)),
  baseline: Schema.optionalKey(Schema.NullOr(Schema.Struct({ completedAt: count, evidence: BloodEvidence }))),
  profile: Schema.optionalKey(Schema.NullOr(profile)),
  traces: Schema.Array(report)
})
const key = (test: typeof choice.Type) => test.path + "#" + test.name
const invalid = (): never => {
  throw new Error("Incomplete or inconsistent Blood evidence. Collect again from a single checked workspace.")
}
const verify = (condition: boolean) => {
  if (!condition) invalid()
}

// A compiler error can include the full source line. Never forward decoding errors or test output.
const parse = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, raw: unknown): S["Type"] =>
  Schema.decodeUnknownOption(schema)(raw).pipe((value) => value._tag === "Some" ? value.value : invalid())

const validate = (data: typeof report.Type, scope: string, tracing: boolean, base: typeof report.Type) => {
  verify(
    data.head === base.head && data.evaluated === base.head && data.compiler_hash === base.compiler_hash &&
      data.target === base.target && data.scope === scope && data.trace === tracing && data.listing !== tracing &&
      data.picked === data.choices.length && data.ok === (data.exit_code === 0) &&
      (tracing ?
        data.listed === 0 && data.picked === 1 && data.executed === 1 :
        data.ok && data.listed === data.picked && data.executed === 0)
  )
  verify(
    new Set(data.choices.map(key)).size === data.picked &&
      new Set(data.choices.map((test) => test.id)).size === data.picked
  )
}

/**
 * Validate live collection inputs before invoking Blood.
 * @category validation
 * @since 1.0.0
 */
export const bloodRequest = (raw: unknown) => parse(Schema.Struct(request), raw)

/**
 * Resolve explicit selectors against unambiguous test names before execution.
 * @category validation
 * @since 1.0.0
 */
export const bloodTraceTargets = (raw: unknown, names: ReadonlyArray<string>) => {
  const listing = parse(report, raw)
  validate(listing, "Workspace", false, listing)
  verify(new Set(names).size === names.length)
  return names.map((name) => {
    const found = listing.choices.filter((test) => test.name === name)
    verify(found.length === 1 && !/^(?:-|bt1_)|[/\\]|\.blood$/.test(name) && Schema.is(path)(name))
    return key(found[0]!)
  })
}

const branch = Schema.Struct({ Branch: Schema.Struct({ to_bb: count }) })
const normalize = ({ step, kind, symbol }: typeof observation.Type["history"][number]): typeof event.Type => {
  if (Schema.is(branch)(kind)) return { step, kind: "Branch", symbol, block: kind.Branch.to_bb }
  if (typeof kind === "object" && kind !== null && "Branch" in kind) {
    verify(typeof kind.Branch !== "object" || kind.Branch === null || !("to_bb" in kind.Branch))
    return { step, kind: "Branch", symbol, block: -1 }
  }
  verify(typeof kind === "string" || (typeof kind === "object" && kind !== null && !Array.isArray(kind)))
  return {
    step,
    kind: kind === "Branch" || kind === "Call" || kind === "Step" || kind === "Return" ? kind : "Other",
    symbol,
    block: -1
  }
}

/**
 * Convert checked compiler JSON to per-test classifier inputs and redacted VM events.
 * @category modeling
 * @since 1.0.0
 */
export const analyzeBlood = (raw: unknown): BloodEvidence => {
  const { at, baseline, changed, check, commit, listing, map, profile, reaching, traces } = parse(input, raw)
  verify(check.head === listing.head && check.evaluated === listing.head)
  verify(!profile || compatible(profile, listing.head, listing.compiler_hash, listing.target))
  validate(listing, "Workspace", false, listing)
  const tests = new Map(listing.choices.map((test) => [key(test), test]))
  const matches = (test: typeof choice.Type) => {
    const expected = tests.get(key(test))
    return expected?.id === test.id && expected.path === test.path && expected.name === test.name
  }
  const depths = new Map<string, number>()
  if (reaching) {
    validate(reaching, "Reaching", false, listing)
    for (const test of reaching.choices) {
      verify(matches(test))
      depths.set(key(test), test.depth)
    }
  }
  const files = new Set(changed)
  const open = files.size > 0 && (!reaching || !changed.every(bloodSource))
  const outline = map.outline.filter((entry) => "name" in entry)
  const overlap = baseline ? profileOverlap(baseline, listing, outline, commit, at, files) : undefined
  const candidates = listing.choices.map((test): CandidateTarget => {
    const target = key(test)
    const distance = files.has(test.path) ? 0 : open ? -1 : depths.get(target) ?? -1
    const reached = distance >= 0
    return {
      target,
      project: ".",
      rule: "blood:test",
      graphDistance: distance,
      testCount: 1,
      mandatory: open || distance === 0,
      impact: {
        directInputMatch: distance === 0,
        affectedInputRatio: distance === 0 ? 1 : 0,
        conservativeSelection: open,
        importReachable: reached,
        importDistance: distance,
        symbolOverlapRatio: overlap?.get(target) ?? 0,
        affectedTestFiles: reached ? 1 : 0,
        affectedTestFileRatio: reached ? 1 : 0,
        exportedSignatureChange: false,
        runtimeBodyChange: false,
        typeOnlyChange: false,
        commentOnlyChange: false,
        hasOpenImport: open,
        unitGranularity: true
      }
    }
  })
  const traced = new Set<string>()
  return {
    schema: "smithers.blood.v1",
    head: listing.head,
    compilerHash: listing.compiler_hash,
    triple: listing.target,
    profile: profile ?? null,
    change: { commit, at, files: changed, candidates },
    definitions: outline.map(({ sig, ...def }) => ({
      ...def,
      needs: sig.includes(" needs "),
      fails: sig.includes(" fails "),
      mutates: sig.includes("mut "),
      moves: sig.includes("move "),
      views: sig.includes("view "),
      ensures: sig.includes(" ensures "),
      requires: sig.includes(" requires ")
    })),
    traces: traces.map((run) => {
      validate(run, "Reaching", true, listing)
      const test = run.choices[0]!
      const target = key(test)
      const { cone, engine, tier } = test
      const obs = test.observation ?? invalid()
      verify(
        matches(test) && !traced.has(target) && cone !== "" && tier !== "" &&
          engine === obs.engine && obs.history.length <= obs.events
      )
      traced.add(target)
      return {
        target,
        cone,
        tier,
        engine,
        stop: obs.stop,
        passed: run.ok,
        steps: obs.steps,
        events: obs.events,
        truncated: obs.events > obs.history.length,
        history: obs.history.map(normalize)
      }
    })
  }
}

const uniqueBindings = (defs: ReadonlyArray<{ readonly name: string; readonly file: string }>) => {
  const files = new Map<string, string | undefined>()
  for (const def of defs) files.set(def.name, files.has(def.name) ? undefined : def.file)
  return files
}

// Call symbols have the form package:qualified.name. Names shared by several
// packages, moved definitions and absent samples supply no coverage evidence.
const profileOverlap = (
  { completedAt, evidence }: NonNullable<typeof input.Type["baseline"]>,
  listing: typeof report.Type,
  definitions: ReadonlyArray<typeof local.Type>,
  commit: string,
  at: number,
  files: ReadonlySet<string>
) => {
  verify(
    evidence.change.at <= completedAt && completedAt < at && evidence.change.commit !== commit &&
      evidence.compilerHash === listing.compiler_hash && evidence.triple === listing.target
  )
  const prior = uniqueBindings(evidence.definitions)
  const current = uniqueBindings(definitions)
  const ratios = new Map<string, number>()
  for (const { history, target } of evidence.traces) {
    const visited = new Set<string>()
    let hits = 0
    for (const { kind, symbol } of history) {
      const colon = symbol.indexOf(":")
      if (kind !== "Call" || colon <= 0 || symbol.startsWith("std:")) continue
      const name = symbol.slice(colon + 1)
      const file = prior.get(name)
      if (file && file === current.get(name) && !visited.has(name)) {
        visited.add(name)
        if (files.has(file)) hits++
      }
    }
    ratios.set(target, visited.size === 0 ? 0 : hits / visited.size)
  }
  return ratios
}

/**
 * Group recorded events by symbol and basic-block destination. Repeated calls
 * remain visible and a truncated history yields lower bounds on counts.
 * @throws {never}
 * @category profiling
 * @since 1.0.0
 */
export const bloodProfile = (evidence: BloodEvidence) =>
  evidence.traces.map((run) => {
    const symbols = new Map<
      string,
      { calls: number; returns: number; steps: number; branches: Record<number, number> }
    >()
    for (const { block, kind, symbol } of run.history) {
      const row = symbols.get(symbol) ?? { calls: 0, returns: 0, steps: 0, branches: {} }
      if (kind === "Call") row.calls++
      if (kind === "Return") row.returns++
      if (kind === "Step") row.steps++
      if (kind === "Branch") row.branches[block] = (row.branches[block] ?? 0) + 1
      symbols.set(symbol, row)
    }
    return {
      target: run.target,
      truncated: run.truncated,
      symbols: Array.from(symbols, ([symbol, row]) => ({ symbol, ...row }))
    }
  })
