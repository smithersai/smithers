import {
  LIMIT,
  PROFILES,
  fail,
  bytes,
  clone,
  object,
  text,
  ident,
  integer,
  parse,
  profile,
  stack,
  steps,
  reference,
  caseCheck,
  stateCheck,
  runtime,
  check,
  human,
  fixture,
  selectedStack,
  report
} from "./sequences-model.mjs"

export async function apply(input, command, ctx) {
  const state = stateCheck(input, ctx),
    cmd = clone(command)
  const fields = {
    save: ["name", "profile", "steps", "reference"],
    pin: ["label", "profile", "revision"],
    unpin: ["reference"],
    fork: ["id", "reference", "name"],
    import: ["fixture"],
    export: ["id"],
    run: ["id", "revision"],
    orders: ["id", "revision"],
    minimize: ["id", "trials", "revision"],
    mutate: ["id", "key", "value", "original"],
    review: ["id", "signature", "reason"],
    policy: ["enabled"],
    remove: ["id"]
  }
  if (!cmd || typeof cmd.op !== "string" || !Object.hasOwn(fields, cmd.op)) fail("Unknown sequence operation")
  object(cmd, ["op", ...fields[cmd.op]], ["op"])
  if (Object.hasOwn(cmd, "profile")) profile(cmd.profile, ctx)
  if (Object.hasOwn(cmd, "revision")) text(cmd.revision, 160)
  const item = () => state.cases.find((item) => item.id === cmd.id) ?? fail("Unknown case")
  const add = (value) => {
    if (state.cases.length >= 24 || state.cases.some((item) => item.id === value.id)) fail("Case limit or duplicate ID")
    state.cases.push(caseCheck(value, state.references, ctx))
  }
  const refId = (value) => (value === undefined || value === "" ? null : ident(value))
  let result,
    download,
    message = "Saved"
  if (cmd.op === "pin") {
    human(ctx)
    if (state.references.length >= 8 || state.references.some((ref) => ref.id === ctx.uid)) fail("Reference limit or duplicate ID")
    const revision = text(cmd.revision ?? ctx.base, 160)
    const selected = selectedStack(revision, ctx)
    const ref = reference(
      { id: ident(ctx.uid), label: cmd.label, profile: cmd.profile ?? "default", stack: clone(selected), revision: ctx.book.revision },
      ctx
    )
    state.references.push(ref)
    result = ref
    message = "Reference pinned"
  } else if (cmd.op === "unpin") {
    human(ctx)
    if (!state.references.some((ref) => ref.id === cmd.reference)) fail("Unknown reference")
    if (state.cases.some((item) => item.reference === cmd.reference)) fail("Remove dependent cases before removing this reference")
    state.references = state.references.filter((ref) => ref.id !== cmd.reference)
    message = "Reference removed"
  } else if (cmd.op === "save") {
    const value = {
      id: ident(ctx.uid),
      name: cmd.name,
      profile: cmd.profile ?? "default",
      steps: steps(cmd.steps, ctx),
      reference: refId(cmd.reference),
      exceptions: []
    }
    add(value)
    result = value
  } else if (cmd.op === "import") {
    const data = clone(parse(cmd.fixture))
    object(data, ["schema", "product", "case", "reference"], ["schema", "product", "case", "reference"])
    object(data.case, ["name", "profile", "steps"], ["name", "profile", "steps"])
    if (data.schema !== "factory/sequences/1" || data.product !== ctx.id) fail("Wrong fixture format or product")
    let ref = null
    if (data.reference !== null) {
      human(ctx)
      object(data.reference, ["label", "profile", "stack", "revision"], ["label", "profile", "stack", "revision"])
      if (state.references.length >= 8) fail("Reference limit reached")
      ref = reference({ ...data.reference, id: ident(ctx.uid + ":ref") }, ctx)
      if (state.references.some((entry) => entry.id === ref.id)) fail("Duplicate reference ID")
      state.references.push(ref)
    }
    const value = { ...data.case, id: ident(ctx.uid), reference: ref?.id ?? null, exceptions: [] }
    add(value)
    result = value
    message = "Fixture imported; review exceptions again"
  } else if (cmd.op === "fork") {
    human(ctx)
    const original = item()
    if (!cmd.reference || cmd.reference === original.reference) fail("Choose a different pinned reference")
    const value = { ...original, id: ident(ctx.uid), name: cmd.name, reference: refId(cmd.reference), exceptions: [] }
    add(value)
    result = value
    message = "Baseline forked; prior comparison preserved"
  } else if (cmd.op === "export") {
    result = fixture(item(), state, ctx)
    download = { name: "sequence-" + item().id.replaceAll(":", "-") + ".json", text: JSON.stringify(result) + "\n" }
    message = "Fixture ready"
  } else if (cmd.op === "policy") {
    human(ctx)
    if (![true, false, "true", "false"].includes(cmd.enabled)) fail("Choose true or false")
    state.policy = cmd.enabled === true || cmd.enabled === "true"
    if (state.policy && !state.cases.length) fail("Save a case before enabling approval checks")
    message = state.policy ? "Approval checks enabled" : "Approval checks disabled"
  } else if (cmd.op === "remove") {
    human(ctx)
    item()
    if (state.policy && state.cases.length === 1) fail("Disable approval checks before removing the last case")
    state.cases = state.cases.filter((value) => value.id !== cmd.id)
    state.reports = state.reports.filter((value) => value.caseId !== cmd.id)
    message = "Case removed"
  } else if (cmd.op === "review") {
    human(ctx)
    const value = item(),
      latest = state.reports.findLast((r) => r.caseId === value.id)
    const found = latest?.failures.find((f) => f.signature === cmd.signature && f.source === "reference")
    if (!found || latest.base !== ctx.base || latest.status !== "fail")
      fail("Run this case on the current base and choose a reference difference")
    if (value.exceptions.length >= 96 || value.exceptions.some((entry) => entry.signature === found.signature))
      fail("Exception limit or duplicate")
    value.exceptions.push({ signature: found.signature, reason: text(cmd.reason, 240) })
    message = "Exact reference difference reviewed"
  } else {
    const value = item(),
      call = runtime()
    const revision = cmd.revision ?? ctx.base
    const target = selectedStack(revision, ctx)
    if (cmd.op === "run") result = await check(value, state, ctx, call, target)
    if (cmd.op === "orders") {
      if (value.steps.length !== 2) fail("Order testing requires exactly two independent steps")
      const [a, b] = value.steps,
        trials = []
      const experiments = [
        ["first alone", [a]],
        ["second alone", [b]],
        ["forward", [a, b]],
        ["reverse", [b, a]],
        ["forward then reverse", [a, b, b, a]]
      ]
      for (const [, sequence] of experiments) {
        // Validate each order independently; no repaired snapshot dependencies.
        steps(sequence.slice(0, 2), ctx)
      }
      for (const [name, sequence] of experiments) {
        trials.push({ name, ...(await check({ ...value, steps: sequence }, state, ctx, call, target)) })
      }
      result = {
        status: trials.some((t) => t.status === "error") ? "error" : trials.some((t) => t.status === "fail") ? "fail" : "pass",
        assertions: trials.reduce((n, t) => n + t.assertions, 0),
        failures: trials.flatMap((t) => t.failures),
        error: trials.find((t) => t.error)?.error ?? "",
        trials
      }
    }
    if (cmd.op === "mutate") {
      let mutant
      if (cmd.original === true || cmd.original === "true") {
        if (cmd.key !== undefined || cmd.value !== undefined) fail("Choose original or a setting mutation")
        mutant = []
      } else {
        if (cmd.original !== undefined) fail("Original must be true when supplied")
        const n = typeof cmd.value === "string" && /^[1-9][0-9]*$/.test(cmd.value) ? Number(cmd.value) : cmd.value
        if (!Object.hasOwn(ctx.core.contracts[ctx.id], cmd.key)) fail("Unknown mutation setting")
        integer(n, 1, ctx.core.contracts[ctx.id][cmd.key][2])
        mutant = [...ctx.core.current(ctx.book), { set: { [cmd.key]: n } }]
        stack(mutant, ctx)
      }
      const control = await check(value, state, ctx, call),
        changed = await check(value, state, ctx, call, mutant)
      result = {
        status: control.status === "pass" && changed.status === "fail" ? "caught" : "unproven",
        assertions: changed.assertions,
        failures: changed.failures,
        error: control.error || changed.error,
        control,
        mutant: changed
      }
    }
    if (cmd.op === "minimize") {
      const budget =
        cmd.trials === undefined ? 32 : typeof cmd.trials === "string" && /^[1-9][0-9]*$/.test(cmd.trials) ? Number(cmd.trials) : cmd.trials
      integer(budget, 2, 64)
      let best = [...value.steps],
        trials = 2
      const initial = await check(value, state, ctx, call, target),
        repeat = await check(value, state, ctx, call, target)
      const signature = initial.failures[0]?.signature
      if (initial.status !== "fail" || repeat.status !== "fail" || !repeat.failures.some((f) => f.signature === signature))
        fail("A repeatable assertion failure is required; setup errors cannot be minimized")
      let last = initial,
        width = Math.max(1, Math.ceil(best.length / 2)),
        interrupted = false
      while (width >= 1 && trials < budget) {
        let reduced = false
        for (let start = 0; start < best.length && trials < budget; start += width) {
          const attempt = best.filter((_, index) => index < start || index >= start + width)
          if (!attempt.length) continue
          try {
            steps(attempt, ctx)
          } catch {
            continue
          }
          const tested = await check({ ...value, steps: attempt }, state, ctx, call, target)
          trials++
          if (tested.status === "error") {
            interrupted = true
            break
          }
          if (tested.status === "fail" && tested.failures.some((f) => f.signature === signature) && trials < budget) {
            const confirmed = await check({ ...value, steps: attempt }, state, ctx, call, target)
            trials++
            if (confirmed.status === "error") {
              interrupted = true
              break
            }
            if (confirmed.status === "fail" && confirmed.failures.some((f) => f.signature === signature)) {
              best = attempt
              last = confirmed
              reduced = true
              break
            }
          }
        }
        if (interrupted) break
        if (!reduced) width = width === 1 ? 0 : Math.floor(width / 2)
      }
      const minimized = { ...value, id: ident(ctx.uid + ":min"), name: value.name.slice(0, 108) + " (minimized)", steps: best }
      add(minimized)
      result = {
        ...last,
        trials,
        interrupted,
        exhausted: trials >= budget,
        oneMinimal: width === 0 && !interrupted && trials < budget,
        originalSteps: value.steps.length,
        steps: best,
        fixture: fixture(minimized, state, ctx)
      }
      download = { name: "sequence-" + minimized.id.replaceAll(":", "-") + ".json", text: JSON.stringify(result.fixture) + "\n" }
    }
    result = { ...result, revision }
    report(state, value, result, cmd.op, ctx, revision)
    message =
      cmd.op === "mutate"
        ? result.status === "caught"
          ? "Defect caught by an assertion"
          : "Protection remains unproven"
        : result.status === "pass"
          ? "Assertions passed"
          : result.status === "fail"
            ? "Assertion difference found"
            : "Replay incomplete"
  }
  stateCheck(state, ctx)
  if (bytes(state) > LIMIT) fail("Sequence storage is full; export and remove a case")
  return { state, message, ...(result === undefined ? {} : { result }), ...(download ? { download } : {}) }
}
export async function guard(input, run, ctx) {
  const state = stateCheck(input, ctx)
  if (!state.policy) return
  if (!state.cases.length) fail("Sequence approval policy has no cases; save a case or disable it")
  const candidate = stack(clone(run.stack), ctx),
    call = runtime()
  for (const item of state.cases) {
    const result = await check(item, state, ctx, call, candidate)
    if (result.status !== "pass")
      fail(
        "Sequence approval blocked: " +
          item.name +
          ". Replay and fix the assertion or review an exact reference difference; a maintainer can disable this policy."
      )
  }
}
export function render(input, ctx) {
  const state = stateCheck(input, ctx),
    e = ctx.esc
  const options = (values) => values.map(([value, label]) => `<option value="${e(value)}">${e(label)}</option>`).join("")
  const profiles = options(PROFILES[ctx.id].map((value) => [value, value]))
  const refs = options([["", "Use expectations"], ...state.references.map((ref) => [ref.id, ref.label])])
  const form = (op, content, label, primary = false) =>
    `<form data-op="${e(op)}">${content}<button class="${e(primary ? "primary" : "outline")}">${e(label)}</button></form>`
  const hidden = (id) => `<input type="hidden" name="id" value="${e(id)}">`
  const revision = `<label>Revision<input name="revision" value="${e(ctx.base)}" required></label>`
  const cards = state.cases
    .map((item) => {
      const last = state.reports.findLast((report) => report.caseId === item.id)
      const actions = ["run", "orders", "minimize", "export", "remove"]
        .map((op) => {
          const controls = ["run", "orders", "minimize"].includes(op) ? revision : ""
          const trials =
            op === "minimize" ? '<label>Replay limit<input name="trials" type="number" min="2" max="64" value="32" required></label>' : ""
          return form(
            op,
            hidden(item.id) + controls + trials,
            { run: "Run", orders: "Test both orders", minimize: "Minimize failure", export: "Export", remove: "Remove" }[op],
            op === "run"
          )
        })
        .join("")
      const differences = [...new Map((last?.failures ?? []).map((f) => [f.signature, f])).values()]
        .map((f) => {
          const canReview =
            f.source === "reference" &&
            last.status === "fail" &&
            last.base === ctx.base &&
            !item.exceptions.some((entry) => entry.signature === f.signature)
          const review = canReview
            ? form(
                "review",
                hidden(item.id) +
                  `<input type="hidden" name="signature" value="${e(f.signature)}"><label>Reason<input name="reason" maxlength="240" required></label>`,
                "Accept exact difference"
              )
            : ""
          return `<li><code>${e(f.step)} · ${e(f.field)}</code><p>${e(JSON.stringify(f.actual))} / expected ${e(JSON.stringify(f.expected))}</p>${review}</li>`
        })
        .join("")
      const mutation = form(
        "mutate",
        hidden(item.id) +
          `<label>Setting<select name="key">${options(Object.keys(ctx.core.contracts[ctx.id]).map((key) => [key, key]))}</select></label><label>Value<input name="value" type="number" min="1" required></label>`,
        "Test disposable mutation"
      )
      const fork = form(
        "fork",
        hidden(item.id) +
          `<label>Name<input name="name" maxlength="120" required></label><label>Reference<select name="reference" required>${options(state.references.map((ref) => [ref.id, ref.label]))}</select></label>`,
        "Fork baseline"
      )
      return [
        `<details><summary>${e(item.name)} · ${e(item.steps.length)} steps · ${e(last?.status ?? "Not run")}</summary>`,
        `<p>${e(item.profile)} · ${e(item.reference ? state.references.find((ref) => ref.id === item.reference).label : "Explicit expectations")} · ${e(item.exceptions.length)} exceptions</p>`,
        `<code>${e(item.id)}</code><pre><code>${e(JSON.stringify(item.steps, null, 2))}</code></pre>`,
        last ? `<p>${e(last.time)} · ${e(last.base)} · ${e(last.assertions)} assertions ${e(last.error)}</p>` : "",
        actions,
        form("mutate", hidden(item.id) + '<input type="hidden" name="original" value="true">', "Check original defect"),
        mutation,
        fork,
        `<ul>${differences}</ul>`,
        `<ul>${item.exceptions.map((entry) => `<li>Reviewed: ${e(entry.reason)} <code>${e(entry.signature)}</code></li>`).join("")}</ul></details>`
      ].join("")
    })
    .join("")
  const references = state.references
    .map(
      (ref) =>
        `<li>${e(ref.label)} · ${e(ref.profile)} · <code>${e(ref.id)}</code>${form("unpin", `<input type="hidden" name="reference" value="${e(ref.id)}">`, "Remove reference")}</li>`
    )
    .join("")
  const save = form(
    "save",
    `<label>Name<input name="name" maxlength="120" required></label><label>Profile<select name="profile">${profiles}</select></label><label>Reference<select name="reference">${refs}</select></label><label>Steps (JSON)<textarea name="steps" rows="6" required></textarea></label>`,
    "Save case",
    true
  )
  const pin = form(
    "pin",
    `<label>Label<input name="label" maxlength="120" required></label><label>Profile<select name="profile">${profiles}</select></label>${revision}`,
    "Pin reference"
  )
  const imported = form("import", '<label>Fixture (JSON)<textarea name="fixture" rows="5" required></textarea></label>', "Import fixture")
  const policy = form(
    "policy",
    `<input type="hidden" name="enabled" value="${e(String(!state.policy))}"><p>Approval replay: ${e(state.policy ? "On" : "Off")}</p>`,
    state.policy ? "Disable approval replay" : "Require approval replay"
  )
  return `<section class="box"><div class="bar"><b>Sequences</b><small>${e(state.cases.length)} cases</small></div><div class="draft"><p>Replay real clients. Keep regressions through rule folds.</p>${save}<details><summary>References and fixtures</summary><p>Original <code>${e(ctx.book.revision)}</code></p><ul>${references}</ul>${pin}${imported}</details>${policy}${cards || "<p>No saved cases.</p>"}</div></section>`
}
