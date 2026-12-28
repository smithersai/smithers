// Code a person added to flow.ts, kept while the canvas or an agent edits the flow.
//
// A draft stores the generated file the person started from and the file they
// saved. Every export merges the two with the file the current steps generate.
// Added lines survive byte for byte. An edit that would rewrite one of them,
// remove a name they use or declare a name twice is a conflict with a line
// number, never a guess. Nothing here runs or parses the code.

export const codeLimit = 64_000
const split = text => text.split("\n")
const tableLimit = 4_000_000

export class CodeConflict extends Error {
  constructor(message, lines) {
    super(message)
    this.name = "CodeConflict"
    this.lines = lines
  }
}

// Lines found once in each list and in the same order in both. Generated
// declarations repeat their brackets, so only these mark the same place.
function anchors(a, b) {
  const place = lines => {
    const seen = new Map()
    lines.forEach((line, i) => seen.set(line, seen.has(line) ? -1 : i))
    return seen
  }
  const right = place(b), pairs = []
  for (const [line, i] of place(a)) if (i >= 0 && right.get(line) >= 0) pairs.push([i, right.get(line)])
  // Longest run that increases on both sides.
  const tops = [], back = new Map()
  for (const pair of pairs) {
    let low = 0, high = tops.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (tops[mid][1] < pair[1]) low = mid + 1
      else high = mid
    }
    back.set(pair, tops[low - 1])
    tops[low] = pair
  }
  const out = []
  for (let pair = tops.at(-1); pair; pair = back.get(pair)) out.push(pair)
  return out.reverse()
}

// Matching line pairs between two lists, in order.
function matches(a, b, i0, i1, j0, j1, out) {
  while (i0 < i1 && j0 < j1 && a[i0] === b[j0]) out.push([i0++, j0++])
  const tail = []
  while (i0 < i1 && j0 < j1 && a[i1 - 1] === b[j1 - 1]) tail.push([--i1, --j1])
  if (i0 < i1 && j0 < j1) {
    const fixed = anchors(a.slice(i0, i1), b.slice(j0, j1))
    if (fixed.length) {
      let i = i0, j = j0
      for (const [x, y] of fixed) {
        matches(a, b, i, i0 + x, j, j0 + y, out)
        out.push([i0 + x, j0 + y])
        i = i0 + x + 1
        j = j0 + y + 1
      }
      matches(a, b, i, i1, j, j1, out)
    } else if ((i1 - i0 + 1) * (j1 - j0 + 1) <= tableLimit) {
      const width = j1 - j0 + 1, height = i1 - i0
      const common = new Uint32Array((height + 1) * width)
      for (let i = height - 1; i >= 0; i--) {
        for (let j = width - 2; j >= 0; j--) {
          common[i * width + j] = a[i0 + i] === b[j0 + j] ? common[(i + 1) * width + j + 1] + 1
            : Math.max(common[(i + 1) * width + j], common[i * width + j + 1])
        }
      }
      for (let i = 0, j = 0; i < height && j < width - 1;) {
        if (a[i0 + i] === b[j0 + j]) out.push([i0 + i++, j0 + j++])
        else if (common[i * width + j + 1] >= common[(i + 1) * width + j]) j++
        else i++
      }
    }
    // Too large to align. One hunk refuses more edits and loses nothing.
  }
  out.push(...tail.reverse())
}

// Replacements that turn one list of lines into another, in order. `start` and
// `end` are positions in `from`; `at` is where the replacement starts in `to`.
export function hunks(from, to) {
  const pairs = []
  matches(from, to, 0, from.length, 0, to.length, pairs)
  const out = []
  let i = 0, j = 0
  for (const [x, y] of [...pairs, [from.length, to.length]]) {
    if (x > i || y > j) out.push({ start: i, end: x, at: j, lines: to.slice(j, y) })
    i = x + 1
    j = y + 1
  }
  // An added or removed declaration can start a few lines early and end on the
  // next one's bracket. Move it to begin after a blank line where it can.
  for (const [n, hunk] of out.entries()) {
    const removed = hunk.end - hunk.start
    if (removed && hunk.lines.length) continue
    const floor = out[n - 1]?.end ?? 0, ceiling = out[n + 1]?.start ?? from.length
    const settled = shift => from[hunk.start + shift - 1] === ""
    const lines = [...hunk.lines]
    // The line that enters at one end equals the line that leaves at the other.
    const size = removed || lines.length
    const line = k => k >= 0 && k < size ? (removed ? from[hunk.start + k] : lines[k])
      : k < 0 ? from[hunk.start + k] : from[hunk.end + k - size]
    let best = settled(0) ? 0 : null
    for (let shift = 1; best === null && hunk.end + shift <= ceiling && line(shift - 1) === line(size + shift - 1); shift++) if (settled(shift)) best = shift
    for (let shift = -1; best === null && hunk.start + shift >= floor && line(shift) === line(size + shift); shift--) if (settled(shift)) best = shift
    if (!best) continue
    hunk.start += best
    hunk.end += best
    hunk.at += best
    if (!removed) hunk.lines = to.slice(hunk.at, hunk.at + size)
  }
  return out
}

const comment = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g
const bare = text => text.replace(comment, match => match.replace(/[^\n]/g, " "))
const declaration = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:const|let|var|function\s*\*?|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm
const imports = /^import\s+(?:type\s+)?([\s\S]*?)\s+from\s*$/gm

// Names a module can refer to at its top level. Two declarations of one name
// are listed once, so a type and a value may share it.
export function topLevelNames(source) {
  const text = bare(source).replace(/[ \t]+$/gm, "")
  const names = new Set(Array.from(text.matchAll(declaration), match => match[1]))
  for (const [, clause] of text.matchAll(imports)) {
    for (const part of clause.replace(/[{}*]/g, ",").split(",")) {
      const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+|^as\s+/).at(-1)
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name)
    }
  }
  return names
}

// The generator separates declarations with a blank line. A blank line inside
// a comment separates nothing.
function standsAlone(lines, at) {
  const before = lines.slice(0, at).join("\n")
  return lines[at - 1] === "" && before.lastIndexOf("/*") <= before.lastIndexOf("*/")
}

const range = (start, count) => count > 1 ? `lines ${start}–${start + count - 1}` : `line ${start}`

// The person's file, updated to what the steps now generate. `owned` lists the
// lines of the result that are theirs, numbered from 1. `cut` lists the lines
// after which they deleted generated text. `keepMine` shows a file that does
// not fit: where the two disagree it has the person's lines.
export function mergeCode(code, next, { keepMine = false } = {}) {
  const base = split(code.base), edited = split(code.edited)
  const mine = hunks(base, edited), theirs = hunks(base, split(next))
  if (!mine.length) return { source: next, owned: [], cut: [], lines: split(next).map((_, n) => n + 1) }
  const conflict = hunk => {
    const count = Math.max(1, hunk.lines.length)
    throw new CodeConflict(`This edit would change your code at flow.ts ${range(hunk.at + 1, count)}.`,
      { from: hunk.at + 1, to: hunk.at + count })
  }
  // `lines[n]` is where line n + 1 of the generated file is in the result.
  const out = [], owned = [], cut = [], lines = []
  let at = 0, i = 0, j = 0
  const take = to => {
    while (at < to) {
      out.push(base[at++])
      lines.push(out.length)
    }
  }
  while (i < mine.length || j < theirs.length) {
    const m = mine[i], t = theirs[j]
    // The canvas made the same change. It is generated text again.
    if (m && t && m.start === t.start && m.end === t.end && m.lines.join("\n") === t.lines.join("\n")) {
      i++
      continue
    }
    // The edit removes the declarations on both sides of added code. The code
    // still stands alone between them.
    if (m && t && m.start === m.end && !t.lines.length && t.start < m.start && m.start < t.end && standsAlone(base, m.start)) {
      theirs.splice(j, 1, { ...t, end: m.start }, { ...t, start: m.start })
      continue
    }
    // This also covers a line added inside a region the edit replaces.
    if (m && t && m.start < t.end && t.start < m.end) {
      if (!keepMine) conflict(m)
      theirs.splice(j, 1)
      continue
    }
    const first = !t || (m && (m.start < t.start || (m.start === t.start && m.end <= t.end)))
    const hunk = first ? m : t
    take(hunk.start)
    if (first) for (let n = hunk.start; n < hunk.end; n++) lines.push(out.length + 1)
    if (first && !hunk.lines.length) cut.push(out.length)
    for (const line of hunk.lines) {
      out.push(line)
      if (first) owned.push(out.length)
      else lines.push(out.length)
    }
    at = hunk.end
    if (first) i++
    else j++
  }
  take(base.length)
  const merged = { source: out.join("\n"), owned, cut, lines }
  if (keepMine) return merged

  // Text can merge cleanly and still break. A renamed or deleted step takes its
  // exported name with it, and a new step can claim a name the person declared.
  const before = topLevelNames(code.base), after = topLevelNames(next)
  // Blank comments across the whole file first. A hunk can start inside one.
  const visible = split(bare(code.edited))
  const added = mine.map(hunk => visible.slice(hunk.at, hunk.at + hunk.lines.length).join("\n"))
  const removed = [...before].filter(name => !after.has(name))
  const usesOf = name => new RegExp("(?<![\\w$.])" + name.replaceAll("$", "\\$") + "(?![\\w$])")
  for (const [index, text] of added.entries()) {
    const own = topLevelNames(text)
    for (const name of removed) {
      if (own.has(name)) continue
      const line = text.split("\n").findIndex(row => usesOf(name).test(row))
      if (line < 0) continue
      const number = mine[index].at + 1 + line
      throw new CodeConflict(`Your code uses ${name} at flow.ts line ${number}. This edit removes ${name}.`, { from: number, to: number })
    }
    for (const name of own) {
      if (!after.has(name) || before.has(name)) continue
      const line = text.split("\n").findIndex(row => usesOf(name).test(row))
      const number = mine[index].at + 1 + Math.max(0, line)
      throw new CodeConflict(`Your code already declares ${name} at flow.ts line ${number}. Give the new step another name.`,
        { from: number, to: number })
    }
  }
  return merged
}

export const invalidCode = code => code !== undefined && (!code || typeof code !== "object" || Array.isArray(code) ||
  ["base", "edited"].some(key => typeof code[key] !== "string" || !code[key] || code[key].length > codeLimit || code[key].includes("\0")) ||
  code.base === code.edited)
