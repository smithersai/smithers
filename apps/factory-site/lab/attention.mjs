// Questions depend on the selected settings, ruling and generated file.
// A change to an unrelated task does not need to invalidate an answer.
function decision(book, key) {
  return book.lab?.rulings?.rules.find((r) => r.status === "approved" && r.key === key)?.id ?? null
}
function inputs(ctx, focus) {
  const { book, core, id } = ctx
  const stack = core.current(book)
  const settings = core.settings(id, stack)
  const data = {}
  if (focus.rule) {
    const keys = focus.rule === "jobs" ? ["jobs", "ceiling"] : [focus.rule]
    for (const key of keys) data[key] = { value: settings[key], decision: decision(book, key) }
  }
  if (focus.path) {
    const selected = core.lookup(book, core.head(book))
    data.file = selected
      ? selected.digests.map((group) => group.find((f) => f.path === focus.path)?.sha ?? null)
      : book.revision
  }
  if (!focus.path && !focus.rule) data.revision = core.head(book)
  return data
}
export function question(ctx) {
  const focus = ctx.book.lab?.steering?.focus
  const previous = ctx.book.lab?.question
  if (!focus?.question || !previous) return null
  const current = inputs(ctx, focus)
  return {
    question: focus.question,
    previous,
    current,
    changed: Object.keys(current).filter((k) => JSON.stringify(current[k]) !== JSON.stringify(previous[k]))
  }
}
function subscribedKeys(job) {
  const keys = [job.intent.key, ...job.deps.map((d) => d.key).filter(Boolean)]
  if (keys.includes("jobs")) keys.push("ceiling")
  return [...new Set(keys)]
}
export function updates(book) {
  const jobs = book.lab?.dispatch?.jobs ?? []
  return jobs
    .filter((j) => j.status !== "done")
    .flatMap((job) => {
      const prior = book.lab.subscriptions?.[job.id]
      if (!prior) return []
      return Object.entries(prior).flatMap(([key, from]) => {
        const to = decision(book, key)
        if (to === from) return []
        const detail = (id) => book.lab.rulings?.rules.find((r) => r.id === id)?.reason ?? "No ruling"
        return [{ job: job.id, title: job.title, key, from, to, before: detail(from), after: detail(to) }]
      })
    })
}
export function track(lab, name, command, result, ctx) {
  if (name === "steering" && command.op === "focus")
    lab.question = lab.steering.focus.question ? inputs(ctx, lab.steering.focus) : null
  if (name === "dispatch" && command.op === "start") {
    const job = lab.dispatch.jobs.find((j) => j.id === result.id)
    const versions = Object.fromEntries(subscribedKeys(job).map((key) => [key, decision(ctx.book, key)]))
    lab.subscriptions = { ...lab.subscriptions, [job.id]: versions }
  }
}
export function preflight(name, command, ctx) {
  if (name === "steering" && command.op === "confirm" && question(ctx)?.changed.length)
    throw Error("The question changed. Review the differences and save your focus again.")
  if (
    name === "dispatch" &&
    ["review", "propose", "authorizeEffect", "beginEffect"].includes(command.op) &&
    command.decision !== "rejected" &&
    updates(ctx.book).some((u) => u.job === command.id)
  )
    throw Error("Ruling changed. Review the replacement and replay this job.")
}
export function notice(name, ctx) {
  const e = ctx.esc
  if (name === "steering") {
    const status = question(ctx)
    if (!status?.changed.length) return ""
    return `<section class="box draft"><b>Review this question again</b><p>${e(status.question)}</p><p>Changed since you asked · ${e(status.changed.join(", "))}</p><pre>${e(JSON.stringify({ before: status.previous, now: status.current }, null, 2))}</pre><p>Check the new values and save the focus again before confirming.</p></section>`
  }
  if (name !== "dispatch") return ""
  return updates(ctx.book)
    .map(
      (u) =>
        `<section class="box draft"><b>${e(u.title)} · ${e(u.key)} changed</b><p><del>${e(u.before)}</del> → ${e(u.after)}</p><p>Review the replacement and replay this job before approval.</p></section>`
    )
    .join("")
}
