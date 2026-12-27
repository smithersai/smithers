import { generate } from "../../.smithers/flows/factory/recipe.ts"

// The selected run determines the editable recipe. Only the host may attest to a Git tree or a CI run.
export function replay(packet, request) {
  const run = packet.runs.find((r) => r.request === request)
  if (!run) throw new Error("Unknown recording")
  const changes = packet.stack.changes.map((c) => {
    if (c.id === "migration" && request === "direct") return { ...c, spec: "collect direct" }
    if (c.id === "impact" && request === "target") return { ...c, spec: "index by target" }
    return c
  })
  const rows = []
  const outputs = {}
  for (const recipe of changes) {
    const { id, needs = [] } = recipe
    const upstream = Object.fromEntries(needs.map((k) => [k, outputs[k]]))
    const body = generate({ recipe, upstream, files: packet.inputs[id] ?? {} })
    const row = { recipe, body, missing: [], extra: [] }
    rows.push(row)
    if (recipe.witness) {
      const required = packet.expected[id]
      const { paths, target } = JSON.parse(body)
      if (target !== recipe.target || !required.length) throw new Error("Invalid witness")
      row.missing = required.filter((path) => !paths.includes(path))
      row.extra = paths.filter((path) => !required.includes(path))
      if (row.missing.length || row.extra.length || paths.length !== required.length) break
    }
    outputs[id] = body
  }
  return { run, rows, stack: { version: 1, changes }, complete: Object.keys(outputs).length === changes.length }
}

export async function checkBytes({ run, rows, complete }) {
  if (run.rows.length !== rows.length || (run.state === "Passed") !== complete)
    throw new Error("Run outcome differs from the host")
  for (const [index, { recipe, body }] of rows.entries()) {
    const recorded = run.rows[index]
    const bytes = new TextEncoder().encode(body)
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    const hex = Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("")
    if (recipe.id !== recorded.id || recorded.bytes !== bytes.length || recorded.digest !== hex)
      throw new Error("Output differs from the host for " + recipe.output)
  }
}
