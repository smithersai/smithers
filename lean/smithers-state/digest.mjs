// What the checks and the tests that read a receipt agree on. No Lean needed.
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const root = import.meta.dirname
const read = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n")
const sha256 = (text) => createHash("sha256").update(text).digest("hex")

/** `main` and every file of this project it imports, in order, with the build files. */
export const oracleSources = (main) => {
  const files = [main]
  for (const file of files) {
    for (const [, module] of read(join(root, file)).matchAll(/^import (\S+)$/gm)) {
      const path = `${module.replaceAll(".", "/")}.lean`
      if (existsSync(join(root, path)) && !files.includes(path)) files.push(path)
    }
  }
  return [...files.sort(), "lakefile.lean", "lean-toolchain"]
}

/** Identifies the model an oracle was built from. A receipt carries it, so it cannot outlive its model. */
export const modelDigest = (main) =>
  sha256(JSON.stringify(oracleSources(main).map((file) => [file, read(join(root, file))])))

const indentOf = (line) => line.length - line.trimStart().length

/**
 * The one declaration of `name` in `source`: its first line, and every line after it that is deeper, blank or closes
 * a bracket at its depth.
 */
export const declaration = (source, name) => {
  const lines = source.split("\n")
  const starts = lines.flatMap((line, index) =>
    new RegExp(`^\\s*(?:export )?(?:const|function) ${name}\\b`).test(line) ? [index] : []
  )
  if (starts.length !== 1) throw new Error(`${starts.length} declarations of ${name}`)
  const [start] = starts
  const depth = indentOf(lines[start])
  const inside = (line) =>
    line.trim() === "" || indentOf(line) > depth || (indentOf(line) === depth && /^\s*[)\]}]/.test(line))
  let end = start + 1
  while (end < lines.length && inside(lines[end])) end++
  return lines.slice(start, end).join("\n")
}

/** `text` without comments and layout, so neither a reworded comment nor a reformat counts as a change. */
const meaning = (text) =>
  text.replaceAll(/\/\*[\s\S]*?\*\//g, " ").split("\n").filter((line) => !line.trimStart().startsWith("//"))
    .join(" ").replaceAll(/\s+/g, " ").trim()

/** Identifies a declaration a hand-written model restates, as it is in `source`. */
export const readingDigest = (source, name) => sha256(meaning(declaration(source, name)))
