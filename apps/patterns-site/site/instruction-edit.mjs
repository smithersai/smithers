import { codeLimit, hunks, mergeCode } from "./code-merge.mjs"
import { generatedTypeScript, instructionTemplate } from "./codegen.mjs"
import { problem, readDraft, walk } from "./flow.mjs"

// Consume exactly the generated scaffold and canonical JSON string tokens.
// Comments, interpolation plumbing and format hints regenerate from the model.
export function instructionChanges(flow, draft) {
  const { parts, fields } = instructionTemplate(flow)
  const changes = new Map()
  const literal = /"(?:[^"\\\r\n]|\\.)*"/uy
  let offset = 0
  for (const [index, { step, text }] of fields.entries()) {
    if (!draft.startsWith(parts[index], offset)) return null
    literal.lastIndex = offset + parts[index].length
    const match = literal.exec(draft)
    if (!match) return null
    offset = literal.lastIndex
    let value
    try { value = JSON.parse(match[0]) } catch { return null }
    if (JSON.stringify(value) !== match[0]) return null
    if (value === text) continue
    const suffix = text.slice(step.text.trim().length)
    if (!value.endsWith(suffix)) return null
    const next = value.slice(0, value.length - suffix.length)
    if (!next || next !== next.trim() || (changes.has(step) && changes.get(step) !== next)) return null
    changes.set(step, next)
  }
  if (draft.slice(offset) !== parts.at(-1) || !changes.size) return null
  const candidate = readDraft(JSON.stringify(flow))
  const originals = [...walk(flow.steps)]
  let index = 0
  for (const step of walk(candidate.steps)) step.text = changes.get(originals[index++]) ?? step.text
  return problem(candidate) ? null : changes
}

const splice = (lines, edits) => {
  const out = []
  let at = 0
  for (const edit of edits) {
    out.push(...lines.slice(at, edit.start), ...edit.lines)
    at = edit.end
  }
  return [...out, ...lines.slice(at)].join("\n")
}

// Split an edited flow.ts into instructions the canvas owns and code it does
// not. The code keeps the generated file it was written against.
export function codeEdit(flow, draft) {
  const file = draft.replace(/\r\n?/g, "\n")
  if (!file.trim()) throw new Error("flow.ts is empty.")
  if (file.length > codeLimit) throw new Error("Keep flow.ts under " + codeLimit.toLocaleString("en-US") + " characters.")
  const generated = generatedTypeScript(flow)
  const lines = generated.split("\n")
  const changes = new Map(), rest = []
  for (const hunk of hunks(lines, file.split("\n"))) {
    const found = instructionChanges(flow, splice(lines, [hunk]))
    if (found && [...found].every(([step, text]) => !changes.has(step) || changes.get(step) === text)) {
      for (const [step, text] of found) changes.set(step, text)
    } else rest.push(hunk)
  }
  if (!rest.length) return { changes, code: undefined }
  const all = { changes: new Map(), code: { base: generated, edited: file } }
  if (!changes.size) return all
  const next = readDraft(JSON.stringify(flow))
  const originals = [...walk(flow.steps)]
  let index = 0
  for (const step of walk(next.steps)) step.text = changes.get(originals[index++]) ?? step.text
  const base = generatedTypeScript(next)
  try {
    const { source } = mergeCode({ base: generated, edited: splice(lines, rest) }, base)
    return { changes, code: source === base ? undefined : { base, edited: source } }
  } catch {
    // The code and an instruction share a line. Keep the whole edit as code.
    return all
  }
}
