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
  /** Failed attempts the runner repeated. Absent when it reported none. */
  readonly reruns?: number
  /** Tests that failed at least once, then passed on a repeat in the same run. */
  readonly recovered?: ReadonlyArray<Recovered>
  /** Kept inside the comparison. The agent receives counts and affected ids only. */
  readonly identities?: Identities
}

/**
 * One test that passed only after failing in the same run.
 *
 * @category models
 * @since 1.0.0
 */
export interface Recovered {
  readonly id: string
  readonly attempts: number
}

interface Identities {
  readonly runner: "pytest" | "unittest" | "tap"
  readonly passed: ReadonlySet<string>
  readonly ambiguous: ReadonlySet<string>
  /** Names whose failures carry their file, because several share the name. */
  readonly located?: ReadonlySet<string>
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
  // pytest-rerunfailures prints RERUN for each failed attempt it repeats, then
  // the final outcome. The tally counts only the final outcome, so without
  // these a flaky pass reads as a clean one.
  // `-rR` names them in a section of its own, which also repeats their outcomes.
  const verboseReruns = outcomes.flatMap((match) => match[2] === "RERUN" ? [match[1]!] : [])
  const rerunText = /^=+[ \t]*rerun test summary info[ \t]*=+[ \t]*\r?\n((?:(?!=).*(?:\r?\n|$))*)/m.exec(text)?.[1] ??
    ""
  const rerunIds = verboseReruns.length === 0 ? collect(rerunText, /^RERUN[ \t]+(.+?)[ \t]*$/gm) : verboseReruns
  const rerunPassed = new Set(collect(rerunText, /^PASSED[ \t]+(.+?)[ \t]*$/gm))
  // Only a terminal pytest summary can certify completion. Earlier diagnostic
  // lines (including test stdout) are not runner tallies.
  const lastLine = text.trimEnd().split("\n").at(-1)!
  const summary = /^(?:=+[ \t]*)?(\d+ [a-z]+(?:,[ \t]*\d+ [a-z]+)*) in \d+(?:\.\d+)?s(?: \([^)]*\))?[ \t]*(?:=+)?$/
    .exec(lastLine)?.[1]
  const tally = summary === undefined ? undefined : count(summary, /\b(\d+) passed\b/)
  const failures = summary === undefined ? undefined : count(summary, /\b(\d+) failed\b/)
  const errors = summary === undefined ? undefined : count(summary, /\b(\d+) errors?\b/)
  const reruns = (summary === undefined ? undefined : count(summary, /\b(\d+) rerun\b/)) ?? rerunIds.length
  const repeats = new Map<string, number>()
  for (const id of rerunIds) repeats.set(id, (repeats.get(id) ?? 0) + 1)
  const stillFailing = new Set(failed)
  const recovered = [...repeats].flatMap(([id, times]) =>
    (named.has(id) || rerunPassed.has(id)) && !stillFailing.has(id) ? [{ id, attempts: times + 1 }] : []
  )
  const hasTally = tally !== undefined || failures !== undefined || errors !== undefined
  const reportedFailed = hasTally ? (failures ?? 0) + (errors ?? 0) : undefined
  if (!hasTally && outcomes.length === 0 && summaryFailed.length === 0) return undefined
  return {
    passed: tally ?? unique(verbosePassed).length,
    failed,
    reportedFailed,
    identities: identities("pytest", agrees ? passedIds : [], [...failed, ...otherIds], tally ?? 0),
    parsed: hasTally && failed.length === reportedFailed,
    ...(reruns === 0 ? {} : { reruns }),
    ...(recovered.length === 0 ? {} : { recovered })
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

// Node doubles backslashes in TAP diagnostics. Only treat them as separators
// on drive paths, since they can be part of a POSIX filename.
const tapPath = (path: string): string => /^[A-Za-z]:[\\/]/.test(path) ? path.replace(/\\{1,2}/g, "/") : path

// Node names the source of a failure in the YAML block right after its outcome.
const failureLocation = (
  after: string,
  cwd: string | undefined
): { readonly file: string; readonly line: string; readonly relative: boolean } | undefined => {
  const block = /^\r?\n([ \t]+)---\r?\n([\s\S]*?)\r?\n\1\.\.\.[ \t]*(?:\r?\n|$)/.exec(after)?.[2]
  const location = block === undefined ? null : /^[ \t]+location: (['"])(.+):(\d+):\d+\1[ \t]*$/m.exec(block)
  if (location === null) return undefined
  const root = cwd === undefined ? undefined : tapPath(cwd).replace(/\/+$/, "") + "/"
  const path = tapPath(location[2]!)
  const file = root !== undefined && path.startsWith(root) ? path.slice(root.length) : location[2]!
  const relative = !/^(?:[\\/]|[A-Za-z]:|file:)/.test(file) && !file.split(/[\\/]/).includes("..")
  return { file, line: location[3]!, relative }
}

/**
 * TAP, which several ecosystems emit and which names each test on its own line.
 *
 * Names are not unique: two files may each hold a test called `works`. When
 * failures share a name, each keeps its own id, so two never read as one. The
 * file under `cwd` tells them apart on the base tree as well. A line number or
 * a position does not, so a report that needs either is not offered for
 * attribution.
 */
const tap = (text: string, cwd?: string): Report | undefined => {
  // TAP prints a nested plan and its test points before the parent outcome.
  // The top-level description cannot prove which child passed on another run.
  let previous = 0
  const matches = [...text.matchAll(/^(not ok|ok)\b[ \t]*\d*[ \t]*-?[ \t]*(.*)$/gm)]
  const outcomes = matches.map((match, index) => {
    const directive = /(?:^|[ \t])#[ \t]*(SKIP|TODO|EXPECTED FAILURE)\b.*$/i.exec(match[2]!)
    const group = /^[ \t]+(?:1\.\.\d+|(?:not )?ok\b)/m.test(text.slice(previous, match.index))
    previous = match.index + match[0].length
    return {
      ok: match[1] === "ok",
      name: match[2]!.slice(0, directive?.index).trim(),
      group,
      directive: directive === null ? undefined : directive[1]!.toUpperCase(),
      after: text.slice(previous, matches[index + 1]?.index),
      position: index + 1
    }
  })
  const failures = outcomes.filter((outcome) => !outcome.ok && outcome.directive === undefined)
  const named = new Map<string, Array<typeof failures[number]>>()
  for (const failure of failures) {
    const same = named.get(failure.name)
    if (same === undefined) named.set(failure.name, [failure])
    else same.push(failure)
  }
  const labels = new Map<number, string>()
  const located = new Set<string>()
  let comparable = true
  for (const [name, same] of named) {
    if (name === "" || same.length === 1) continue
    const places = same.map(({ after }) => failureLocation(after, cwd))
    const known = places.flatMap((place) => place === undefined ? [] : [place])
    const distinct = (keys: ReadonlyArray<string>) => keys.length === same.length && new Set(keys).size === same.length
    const files = known.map(({ file }) => file)
    const lines = known.map(({ file, line }) => `${file}:${line}`)
    if (distinct(files)) {
      located.add(name)
      comparable &&= known.every(({ relative }) => relative)
      same.forEach(({ position }, index) => labels.set(position, `${name} (${files[index]})`))
    } else {
      comparable = false
      same.forEach(({ position }, index) =>
        labels.set(position, `${name} (${distinct(lines) ? lines[index] : `test ${position}`})`)
      )
    }
  }
  const idOf = (outcome: typeof outcomes[number]) => labels.get(outcome.position) ?? outcome.name
  const failed = failures.flatMap((outcome) => outcome.name === "" ? [] : [idOf(outcome)])
  const passed = outcomes.filter((outcome) => outcome.ok && outcome.directive !== "SKIP").length
  const passedIds: Array<string> = []
  const otherIds: Array<string> = []
  for (const outcome of outcomes) {
    const ids = outcome.ok && outcome.directive === undefined ? passedIds : otherIds
    ids.push(idOf(outcome))
  }
  const groups = outcomes.flatMap((outcome) => outcome.group ? [idOf(outcome)] : [])
  const plans = collect(text, /^1\.\.(\d+)\b/gm)
  if (outcomes.length === 0 && plans.length === 0) return undefined
  const reportedFailed = failures.length
  return {
    passed,
    failed,
    reportedFailed,
    identities: { ...identities("tap", passedIds, otherIds, passedIds.length, groups), located },
    parsed: plans.length === 1 && outcomes.length === Number(plans[0]) && comparable &&
      failed.length === reportedFailed && !/^Bail out!/im.test(text)
  }
}

/**
 * Reads one run's report, or says plainly that it could not. `cwd` is where the
 * runner started, which makes the files it names comparable between trees.
 *
 * @category parsing
 * @since 1.0.0
 */
export const parse = (text: string, cwd?: string): Report => {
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
    const report = reader(text, cwd)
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
export const read = (
  streams: { readonly stdout: string; readonly stderr: string },
  cwd?: string
): Report => {
  if (streams.stderr === "") return parse(streams.stdout, cwd)
  if (streams.stdout === "") return parse(streams.stderr, cwd)
  const complete = [parse(streams.stdout, cwd), parse(streams.stderr, cwd)].filter((report) => report.parsed)
  if (complete.length > 1) return { passed: 0, failed: [], reportedFailed: undefined, parsed: false }
  return complete[0] ?? parse(`${streams.stdout}\n${streams.stderr}`, cwd)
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
  // Several failures share a name on one tree and one has it on the other. That
  // one could be any of them, and blaming a change needs to know which.
  const unclear = (named: Report, bare: ReadonlySet<string>) =>
    [...named.identities?.located ?? []].some((name) => bare.has(name))
  if (unclear(current, before) || unclear(base, now)) return undefined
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
