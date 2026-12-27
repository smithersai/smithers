/**
 * What a test runner said, read out of what it printed.
 *
 * A suite's answer is two facts — how many passed, and which ones failed — and
 * a runner spends twenty to thirty kilobytes of stdout saying them. Paying a
 * model to read that is the expensive way to learn a number, and the measured
 * program shows what it costs: sixteen frames on sphinx-8721 existed because a
 * pre-existing failure was never isolated, and the failure *names* were in the
 * output all along.
 *
 * The parsers below recognise the report shapes the standard runners print.
 * Precision is the design constraint, exactly as in `Probe`: a reader claims a
 * complete report only when the runner printed an authoritative completion
 * statement and the observed outcomes agree with it. Pytest requires a tally,
 * TAP requires a plan with every planned outcome, and unittest requires its
 * `Ran` line plus an `OK` or `FAILED` summary. Incomplete captures still return
 * the outcomes they contain with `parsed: false`. A wrong failure set is worse
 * than no failure set, because attribution is built on it.
 *
 * @since 1.0.0
 */

/**
 * One run's outcome as this module could read it.
 *
 * @category models
 * @since 1.0.0
 */
export interface Report {
  readonly passed: number
  readonly failed: ReadonlyArray<string>
  readonly reportedFailed: number | undefined
  readonly parsed: boolean
  /** Kept inside the comparison. The agent receives counts and affected ids only. */
  readonly identities?: Identities
}

interface Identities {
  readonly runner: "pytest" | "unittest" | "tap"
  readonly passed: ReadonlySet<string>
  readonly ambiguous: ReadonlySet<string>
}

// A duplicate in either run can make a deleted failure look like its passing
// namesake. Count all outcomes, including skipped tests, when checking uniqueness.
const identities = (
  runner: Identities["runner"],
  passed: ReadonlyArray<string>,
  others: ReadonlyArray<string>,
  tally: number,
  groups: ReadonlyArray<string> = []
): Identities => {
  const seen = new Set<string>()
  const ambiguous = new Set(groups)
  for (const id of [...passed, ...others]) {
    if (seen.has(id)) ambiguous.add(id)
    seen.add(id)
  }
  return { runner, passed: new Set(passed.length === tally ? passed : []), ambiguous }
}

const unique = (ids: ReadonlyArray<string>): ReadonlyArray<string> => [...new Set(ids)]

const collect = (text: string, pattern: RegExp): ReadonlyArray<string> => {
  const found: Array<string> = []
  for (const match of text.matchAll(pattern)) {
    found.push(match[1]!)
  }
  return found
}

const count = (text: string, pattern: RegExp): number | undefined => {
  const match = pattern.exec(text)
  return match === null ? undefined : Number(match[1])
}

/**
 * pytest, in every verbosity it is normally run at.
 *
 * The short summary (`-rA`, and the default on failure) prints one
 * `FAILED path::id - reason` line per failure, and the tally line prints the
 * authoritative counts. Verbose outcome lines preserve observations from an
 * incomplete capture but cannot establish that the run completed.
 */
const pytest = (text: string): Report | undefined => {
  // Summary lines follow pytest's `short test summary info` rule. Captured log
  // sections before it print records such as `ERROR    app:views.py:12 boom`
  // that have the same shape, so they are not read as test ids.
  const summaryRule = [...text.matchAll(/^=+[ \t]*short test summary info[ \t]*=+[ \t]*$/gm)].at(-1)
  const summaryText = summaryRule === undefined ? text : text.slice(summaryRule.index)
  const summaryFailed = collect(summaryText, /^(?:FAILED|ERROR)[ \t]+(.+?)(?:[ \t]+-[ \t]+.*)?$/gm)
  // Captured stdout in a failure or pass section can itself contain lines
  // resembling verbose test outcomes. Only inspect the runner's progress.
  const details = /^=+[ \t]+(?:FAILURES|ERRORS|PASSES|warnings summary|short test summary info)[ \t]+=+/m.exec(text)
  const progress = text.slice(0, details?.index)
  const status = /^(.*\S)[ \t]+(PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS|RERUN)(?:[ \t]+.*)?$/gm
  const outcomes = [...progress.matchAll(status)]
  const verboseFailed = outcomes.flatMap((match) => match[2] === "FAILED" || match[2] === "ERROR" ? [match[1]!] : [])
  const verbosePassed = outcomes.flatMap((match) => match[2] === "PASSED" ? [match[1]!] : [])
  // -rA can repeat the same outcomes in the short summary. Do not count a
  // second rendering as another test, or accept contradictory pass lists.
  const summaryPassed = collect(summaryRule === undefined ? progress : summaryText, /^PASSED[ \t]+(.+)$/gm)
  const passedIds = verbosePassed.length === 0 ? summaryPassed : verbosePassed
  const named = new Set(passedIds)
  const agrees = summaryPassed.length === 0 ||
    (summaryPassed.length === passedIds.length && summaryPassed.every((id) => named.has(id)))
  const otherIds = outcomes.flatMap((match) =>
    match[2] === "PASSED" || match[2] === "FAILED" || match[2] === "ERROR" ? [] : [match[1]!]
  )
  const failed = unique([...summaryFailed, ...verboseFailed])
  // Only a terminal pytest summary can certify completion. Earlier diagnostic
  // lines (including test stdout) are not runner tallies.
  const lastLine = text.trimEnd().split("\n").at(-1)!
  const summary = /^(?:=+[ \t]*)?(\d+ [a-z]+(?:,[ \t]*\d+ [a-z]+)*) in \d+(?:\.\d+)?s(?: \([^)]*\))?[ \t]*(?:=+)?$/
    .exec(lastLine)?.[1]
  const tally = summary === undefined ? undefined : count(summary, /\b(\d+) passed\b/)
  const failures = summary === undefined ? undefined : count(summary, /\b(\d+) failed\b/)
  const errors = summary === undefined ? undefined : count(summary, /\b(\d+) errors?\b/)
  const hasTally = tally !== undefined || failures !== undefined || errors !== undefined
  const reportedFailed = hasTally ? (failures ?? 0) + (errors ?? 0) : undefined
  if (!hasTally && outcomes.length === 0 && summaryFailed.length === 0) return undefined
  return {
    passed: tally ?? unique(verbosePassed).length,
    failed,
    reportedFailed,
    identities: identities("pytest", agrees ? passedIds : [], [...failed, ...otherIds], tally ?? 0),
    parsed: hasTally && failed.length === reportedFailed
  }
}

const unittestId = (method: string, owner: string): string =>
  owner.endsWith("." + method) ? owner : owner + "." + method

/**
 * unittest, whose failures name a method and a class in the opposite order to
 * the dotted id everything else uses.
 */
const unittest = (text: string): Report | undefined => {
  const ran = count(text, /^Ran (\d+) tests?\b/m)
  const outcomes = [...text.matchAll(/^(?:FAIL|ERROR|UNEXPECTED SUCCESS):[ \t]+(\S+)[ \t]+\(([^)\s]+)\)/gm)]
  if (ran === undefined && outcomes.length === 0) return undefined
  const failed = unique(outcomes.map((match) => unittestId(match[1]!, match[2]!)))
  const summary = /^(OK|FAILED)(?: \(([^)]*)\))?[ \t]*$/m.exec(text)
  const counts = new Map<string, number>()
  let known = summary !== null
  for (const entry of summary?.[2]?.split(", ") ?? []) {
    const match = /^(failures|errors|skipped|expected failures|unexpected successes)=(\d+)$/.exec(entry)
    if (match === null || counts.has(match[1]!)) known = false
    else counts.set(match[1]!, Number(match[2]))
  }
  const reportedFailed = known
    ? (counts.get("failures") ?? 0) + (counts.get("errors") ?? 0) + (counts.get("unexpected successes") ?? 0)
    : undefined
  const skipped = counts.get("skipped") ?? 0
  const expectedFailures = counts.get("expected failures") ?? 0
  const passed = ran === undefined || reportedFailed === undefined
    ? 0
    : Math.max(0, ran - reportedFailed - skipped - expectedFailures)
  const passedIds: Array<string> = []
  const otherIds = [...failed]
  const verbose = /^(\S+) \(([^)\s]+)\) \.\.\. (ok|skipped(?: .*)?|expected failure)$/gm
  const progress = text.slice(0, /^={5,}$/m.exec(text)?.index)
  for (const match of progress.matchAll(verbose)) {
    const ids = match[3] === "ok" ? passedIds : otherIds
    ids.push(unittestId(match[1]!, match[2]!))
  }
  return {
    passed,
    failed,
    reportedFailed,
    identities: identities("unittest", passedIds, otherIds, passed),
    parsed: ran !== undefined && reportedFailed !== undefined && failed.length === reportedFailed &&
      (summary?.[1] === "OK" ? reportedFailed === 0 : reportedFailed > 0) &&
      passed + failed.length + skipped + expectedFailures === ran
  }
}

/**
 * TAP, which several ecosystems emit and which names each test on its own line.
 */
const tap = (text: string): Report | undefined => {
  // TAP prints a nested plan and its test points before the parent outcome.
  // The top-level description cannot prove which child passed on another run.
  let previous = 0
  const groups: Array<string> = []
  const outcomes = [...text.matchAll(/^(not ok|ok)\b[ \t]*\d*[ \t]*-?[ \t]*(.*)$/gm)].map((match) => {
    const directive = /(?:^|[ \t])#[ \t]*(SKIP|TODO|EXPECTED FAILURE)\b.*$/i.exec(match[2]!)
    const id = match[2]!.slice(0, directive?.index).trim()
    if (/^[ \t]+(?:1\.\.\d+|(?:not )?ok\b)/m.test(text.slice(previous, match.index))) groups.push(id)
    previous = match.index + match[0].length
    return {
      ok: match[1] === "ok",
      id,
      directive: directive === null ? undefined : directive[1]!.toUpperCase()
    }
  })
  const failures = outcomes.filter((outcome) => !outcome.ok && outcome.directive === undefined)
  const failed = unique(failures.flatMap((outcome) => outcome.id === "" ? [] : [outcome.id]))
  const passed = outcomes.filter((outcome) => outcome.ok && outcome.directive !== "SKIP").length
  const passedIds: Array<string> = []
  const otherIds: Array<string> = []
  for (const outcome of outcomes) {
    const ids = outcome.ok && outcome.directive === undefined ? passedIds : otherIds
    ids.push(outcome.id)
  }
  const plans = collect(text, /^1\.\.(\d+)\b/gm)
  if (outcomes.length === 0 && plans.length === 0) return undefined
  const reportedFailed = failures.length
  return {
    passed,
    failed,
    reportedFailed,
    identities: identities("tap", passedIds, otherIds, passedIds.length, groups),
    parsed: plans.length === 1 && outcomes.length === Number(plans[0]) &&
      failed.length === reportedFailed && !/^Bail out!/im.test(text)
  }
}

/**
 * Reads one run's report, or says plainly that it could not.
 *
 * @category parsing
 * @since 1.0.0
 */
export const parse = (text: string): Report => {
  const hasUnittest = /^Ran \d+ tests?\b/m.test(text)
  const lastLine = text.trimEnd().split("\n").at(-1)!
  const hasPytest = /^(?:=+[ \t]*)?\d+ [a-z]+(?:,[ \t]*\d+ [a-z]+)* in \d+(?:\.\d+)?s(?: \([^)]*\))?[ \t]*(?:=+)?$/
    .test(lastLine)
  const hasTap = /^(?:TAP version \d+|1\.\.\d+)/m.test(text) ||
    (!hasUnittest && !hasPytest && /^(?:not ok|ok)\b/m.test(text))
  // Two runner completion signatures in one capture cannot establish which
  // protocol owns the outcomes. Never attribute such a report.
  if ([hasTap, hasUnittest, hasPytest].filter(Boolean).length > 1) {
    return { passed: 0, failed: [], reportedFailed: undefined, parsed: false }
  }
  const readers = hasTap ? [tap] : hasUnittest ? [unittest] : hasPytest ? [pytest] : [unittest, pytest, tap]
  for (const reader of readers) {
    const report = reader(text)
    if (report !== undefined) return report
  }
  return { passed: 0, failed: [], reportedFailed: undefined, parsed: false }
}

/**
 * Reads one run's report from its two output streams.
 *
 * Runners report on one stream: pytest and TAP on stdout, unittest on stderr.
 * Joining the streams first would put stray text from the other stream after
 * the report, where it hides pytest's terminal tally. A stream that holds a
 * complete report on its own is that report. When neither does, read the
 * joined text. Two complete reports leave the outcome ambiguous.
 *
 * @category parsing
 * @since 1.0.0
 */
export const read = (streams: { readonly stdout: string; readonly stderr: string }): Report => {
  if (streams.stderr === "") return parse(streams.stdout)
  if (streams.stdout === "") return parse(streams.stderr)
  const complete = [parse(streams.stdout), parse(streams.stderr)].filter((report) => report.parsed)
  if (complete.length > 1) return { passed: 0, failed: [], reportedFailed: undefined, parsed: false }
  return complete[0] ?? parse(`${streams.stdout}\n${streams.stderr}`)
}

/**
 * How two runs of the same command differ, which is the whole of attribution.
 *
 * @category parsing
 * @since 1.0.0
 */
export const attribute = (
  current: Report,
  base: Report
): {
  readonly introduced: ReadonlyArray<string>
  readonly preexisting: ReadonlyArray<string>
  readonly fixed: ReadonlyArray<string>
} | undefined => {
  if (!current.parsed || !base.parsed) return undefined
  const before = new Set(base.failed)
  const now = new Set(current.failed)
  return {
    introduced: current.failed.filter((id) => !before.has(id)),
    preexisting: current.failed.filter((id) => before.has(id)),
    fixed: base.failed.filter((id) =>
      current.identities?.passed.has(id) &&
      base.identities?.runner === current.identities.runner &&
      !base.identities.ambiguous.has(id) &&
      !current.identities.ambiguous.has(id) &&
      !now.has(id)
    )
  }
}
