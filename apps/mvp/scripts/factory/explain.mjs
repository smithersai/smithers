import { digest } from "./repository.mjs"

/**
 * One digest per input of a packet: the rule, each file and each earlier output.
 * Files use their Git blob ID. A packet holds a file's text or its ID depending on
 * the rule, so hashing the packet would report a file as changed when only the rule did.
 */
export function inputsOf(packet, tree) {
  const { recipe, files, upstream } = JSON.parse(packet)
  return Object.fromEntries([
    ["rule", digest(JSON.stringify(recipe))],
    ...Object.keys(files).map((path) => ["file:" + path, tree.files.get(path).oid]),
    ...Object.entries(upstream).map(([id, body]) => ["output:" + id, digest(body)])
  ])
}

const label = (key) => (key === "rule" ? "the rule" : key.slice(key.indexOf(":") + 1))
const name = (key) => (key.startsWith("output:") ? "output of " : "") + label(key)
const list = (items) =>
  items.length < 3 ? items.join(" and ") : items.slice(0, 2).join(", ") + " and " + (items.length - 2) + " more"

/**
 * Say why a step was reused or ran again. `earlier` holds this change's rows from
 * past runs, newest first. A row stored before inputs were recorded explains nothing.
 */
export function explain(step, earlier) {
  const known = earlier.filter((row) => row.inputs && row.digest)
  const same = known.find((row) => row.input === step.input)
  if (step.reused) {
    return { why: same ? "Same inputs as run " + same.request : "Same inputs as a saved result", changed: [] }
  }
  const last = known[0]
  if (!last) return { why: "No earlier result to compare", changed: [] }
  if (last.input === step.input) {
    return {
      why:
        last.toolchain === step.toolchain
          ? "Inputs are unchanged since run " + last.request + ", but no saved result was available"
          : "Inputs are unchanged since run " + last.request + ". The Factory toolchain changed",
      changed: []
    }
  }
  const keys = [...new Set([...Object.keys(last.inputs), ...Object.keys(step.inputs)])].sort()
  const changed = keys.flatMap((key) => {
    const before = last.inputs[key]
    const after = step.inputs[key]
    if (before === after) return []
    return [{ input: name(key), state: before === undefined ? "added" : after === undefined ? "removed" : "changed" }]
  })
  // The rule decides which files count, so lead with it.
  const parts = ["changed", "added", "removed"].flatMap((state) => {
    const names = changed.filter((row) => row.state === state).map((row) => row.input)
    if (!names.length) return []
    names.sort((a, b) => Number(b === "the rule") - Number(a === "the rule"))
    return [list(names) + " " + state]
  })
  const text = parts.join(", ") + " since run " + last.request
  return { why: text.replace(/^the rule/, "The rule").replace(/^output of/, "Output of"), changed }
}
