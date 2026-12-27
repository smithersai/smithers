// Embedded as source by explorer.mjs. Keep this function free of I/O and external bindings.
export function discover(events) {
  const instructions = {
    search: "Find the relevant code, tests and repository instructions.",
    inspect: "Read the affected files and record the current behavior.",
    reproduce: "Reproduce the problem with a focused failing check.",
    edit: "Apply the smallest scoped change that satisfies the request.",
    test: "Run the applicable checks. Stop on failure and report the evidence.",
    review: "Review the diff for correctness, unrelated changes and private data.",
    document: "Update the public usage example and verify its instructions."
  }
  const operations = Object.keys(instructions)
  const states = ["blocked", "running", "shipped"]
  const requireValid = (ok, message) => {
    if (!ok) throw new Error(message)
  }
  const text = (value, limit) => typeof value === "string" && value.length <= limit && value.trim().length > 0
  const optional = (value, limit) => value === undefined || text(value, limit)
  // Bound visible metadata before multiplying it into the activity and proposal lists.
  let remaining = 256 * 1024
  const validSteps = (steps) =>
    Array.isArray(steps) && steps.length <= 1000 && steps.every((s) => operations.includes(s))
  requireValid(Array.isArray(events) && events.length > 0 && events.length <= 1000, "Choose 1–1,000 session records.")
  const byId = new Map()
  const runs = events.map((event, i) => {
    const {
      id,
      parent,
      repo,
      status,
      agent,
      host,
      title,
      steps = [],
      evidence,
      decision,
      progress,
      seconds,
      heldOut,
      transcript
    } = event ?? {}
    requireValid(
      [id, repo, agent, host].every((v) => text(v, 128)) &&
        text(title, 256) &&
        states.includes(status) &&
        validSteps(steps) &&
        optional(parent, 128) &&
        optional(evidence, 2048) &&
        optional(decision, 2048) &&
        optional(transcript, 65536) &&
        (progress === undefined || (Number.isInteger(progress) && progress >= 0 && progress <= 100)) &&
        (seconds === undefined || (Number.isSafeInteger(seconds) && seconds > 0)) &&
        (heldOut === undefined || typeof heldOut === "boolean"),
      "Check the fields and steps in record " + (i + 1) + "."
    )
    for (const field of [id, repo, agent, host, title, evidence, decision]) remaining -= field?.length ?? 0
    requireValid(remaining >= 0, "Shorten the session details or select fewer records.")
    requireValid(!byId.has(id), "Use unique session IDs.")
    const run = {
      id,
      parent,
      repo,
      status,
      agent,
      host,
      title,
      steps: steps.slice(),
      evidence,
      decision,
      progress,
      seconds,
      heldOut,
      children: [],
      index: i
    }
    byId.set(id, run)
    return run
  })

  // A fan-out is one example. A blocked descendant takes precedence over an active parent.
  const roots = runs.filter((run) => !run.parent)
  for (const run of runs) {
    if (!run.parent) continue
    const parent = byId.get(run.parent)
    requireValid(parent?.repo === run.repo, "Include every parent in the same repository.")
    requireValid(!run.heldOut, "Mark the whole parent session as held out.")
    parent.children.push(run)
  }
  let visited = 0
  function rollup(run, depth) {
    requireValid(depth <= 16, "Limit the session tree to 16 levels.")
    visited++
    run.overall = states[Math.min(states.indexOf(run.status), ...run.children.map((c) => rollup(c, depth + 1)))]
    return states.indexOf(run.overall)
  }
  for (const run of roots) rollup(run, 1)
  requireValid(visited === runs.length, "Remove the circular parent reference.")
  roots.sort((a, b) => states.indexOf(a.overall) - states.indexOf(b.overall))

  // Never choose the test case based on its similarity to a proposal.
  const training = new Map()
  const withheld = new Map()
  for (const run of roots) {
    if (run.heldOut) {
      requireValid(!withheld.has(run.repo), "Select one held-out session per repository.")
      withheld.set(run.repo, run)
    } else if (run.overall === "shipped" && new Set(run.steps).size >= 2) {
      const key = JSON.stringify([run.repo, run.steps])
      if (!training.has(key)) training.set(key, [])
      training.get(key).push(run)
    }
  }
  function evaluate(examples, steps) {
    requireValid(validSteps(steps) && new Set(steps).size >= 2, "Choose at least two different steps.")
    const held = withheld.get(examples[0].repo)
    if (!held) return { result: "needs case" }
    // Trace replay. Every required step must be observed in order, including repeats.
    let matched = 0
    for (const actual of held.steps) if (steps[matched] === actual) matched++
    const pass = matched === steps.length && held.overall === "shipped"
    const check = { result: pass ? "passed" : "failed", held, matched }
    if (pass && held.seconds && examples.every((e) => e.seconds)) {
      const times = examples.map((e) => e.seconds).sort((a, b) => a - b)
      const mid = Math.floor(times.length / 2)
      check.baseline = times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2
      check.saved = check.baseline - held.seconds
    }
    return check
  }
  const proposals = [...training.values()]
    .filter((examples) => examples.length >= 3)
    .map((examples) => {
      const steps = examples[0].steps.slice()
      return { examples, steps, check: evaluate(examples, steps) }
    })
  // Only fixed instructions and vocabulary can enter a portable artifact.
  function skill(steps) {
    requireValid(validSteps(steps) && new Set(steps).size >= 2, "Choose at least two different steps.")
    return [
      "---",
      "name: factory-checklist",
      "description: Follow this procedure when the owner requests a Factory checklist for a repository change.",
      "---",
      "",
      "# Factory checklist",
      "",
      "Confirm the scope and required evidence with the owner before starting.",
      "",
      ...steps.map((op, i) => i + 1 + ". " + instructions[op]),
      "",
      "Report the outcome, evidence and any unresolved decisions.",
      ""
    ].join("\n")
  }
  return { roots, proposals, operations, evaluate, skill }
}
