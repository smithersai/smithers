import { exercise } from "../workshop-source.mjs"
// Keep the evaluator outside the recipe under review. A candidate may
// propose fewer rules but cannot select a different expected contract.
export async function apply(state, command, ctx) {
  if (!["challenge", "sweep", "propose"].includes(command.op)) throw Error("Choose challenge, sweep or propose")
  const { core, book, base, id } = ctx
  const rules = core.current(book)
  if (!rules.length) throw Error("Accept a rule first.")
  if (command.op === "sweep") {
    let next = state
    const candidates = []
    for (let i = 0; i < rules.length; i++) {
      const { state: updated, result } = await apply(next, { op: "challenge", index: i }, ctx)
      next = updated
      if (!result.changed.length && result.checks.every((row) => row.observed === row.want)) candidates.push(i)
    }
    return {
      state: next,
      result: { candidates },
      message: "Tested " + rules.length + " rules · " + candidates.length + " possible removals"
    }
  }
  const index = Number(command.index)
  if (!/^(0|[1-9][0-9]?)$/.test(String(command.index)) || !rules[index]) throw Error("Choose a rule")
  const expected = core.settings(id, rules)
  const candidate = rules.filter((_, i) => i !== index)
  const actual = core.settings(id, candidate)
  const probes = async (stack) => {
    const profiles = id === "smithers" ? ["default", "serial"] : ["default", "effect"]
    const groups = await Promise.all(
      profiles.map(async (profile) => {
        const checks = await exercise(profile, ctx.client(profile, stack), expected)
        return checks.map(([name, observed, want]) => ({ profile, name, observed, want }))
      })
    )
    return groups.flat()
  }
  const before = await probes(rules)
  if (before.some((row) => row.observed !== row.want))
    throw Error("Current rules failed their own contract. Repair the baseline first.")
  const checks = await probes(candidate)
  const failures = checks.filter((row) => row.observed !== row.want)
  const prior = core.files(id, rules)
  const changed = core
    .files(id, candidate, !candidate.length)
    .flatMap((files, i) => files.filter((f, j) => f.text !== prior[i][j].text).map((f) => f.path))
  const report = { base, index, time: ctx.now, expected, actual, checks, changed }
  if (command.op === "propose" && (failures.length || changed.length)) throw Error("Removal would change the contract")
  return {
    ...(command.op === "propose"
      ? { proposal: { index, reason: "Remove redundant rule #" + (index + 1) + " after replay" } }
      : {}),
    state: { reports: [report, ...(state.reports ?? [])].slice(0, 32) },
    result: report,
    message: failures.length
      ? "Counterexample saved"
      : changed.length
        ? "Checks passed, but generated files changed."
        : "Identical output. Review the removal in Changes."
  }
}
export function render(state, ctx) {
  const { book, core, esc, base, id } = ctx
  const rules = core.current(book)
  const options = rules
    .map((r, i) => `<option value="${i}">#${i + 1} · ${esc(JSON.stringify(r.set))}</option>`)
    .join("")
  return (
    `<section class="box"><div class="bar"><b>Can we drop a rule?</b></div><div class="draft">
  <p>Try a deletion against today’s expectations. Save the result without changing the recipe.</p>
  ${options ? `<form data-op="challenge"><label>Rule<select name="index">${options}</select></label><button class="primary">Test removal</button></form><form data-op="sweep"><button class="outline">Test every removal</button></form>` : "<p>Accept a change to try a deletion.</p>"}
  </div></section>` +
    (state.reports ?? [])
      .map((r) => {
        const failures = r.checks.filter((row) => row.observed !== row.want)
        return `<section class="box"><div class="bar"><b>Rule #${r.index + 1} · ${failures.length ? "Behavior changed" : r.changed.length ? "Files changed" : "Identical"}</b><small>${esc(r.time)} · ${r.base === base ? "Current" : "Historical"}</small></div>
    <div class="draft"><p>${r.checks.length - failures.length} of ${r.checks.length} checks passed · ${r.changed.length} changed files</p>
    ${failures.map((f) => `<p><b>${esc(f.profile)} / ${esc(f.name)}</b> · Expected ${esc(f.want)}, saw ${esc(f.observed)}</p>`).join("")}
    <details><summary>Cases and expected values</summary><pre>${esc(JSON.stringify(r.checks, null, 2))}</pre></details>
    ${r.base === base && !r.changed.length && !failures.length ? `<form data-op="propose"><input type="hidden" name="index" value="${r.index}"><button class="primary">Propose removal</button></form>` : ""}
    </div></section>`
      })
      .join("")
  )
}
