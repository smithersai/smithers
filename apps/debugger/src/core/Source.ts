/**
 * Reads a script's source text without running it: the checks a script must
 * pass before it is compiled, and the lines its flows, actions and call sites
 * sit on. The debugger highlights these lines; nothing here pauses a run.
 */

/** A script id: also the prefix of every tag the script may declare. */
export const idPattern = /^[a-z][a-z0-9-]{0,39}$/

/** Ids the command catalog owns. A script can never take one. */
export const reservedIds: ReadonlySet<string> = new Set(["script", "run", "skill", "ui", "doctor", "system", "smithers"])

/** Modules a script may import. */
export const allowedImports: ReadonlySet<string> = new Set(["@smthrs/flow", "@smthrs/plan", "effect"])

export const maxSourceBytes = 64 * 1024

export interface Diagnostic {
  readonly line: number
  readonly column: number
  readonly code: string
  readonly message: string
}

export interface Declaration {
  readonly kind: "flow" | "action"
  readonly tag: string
  /** The bound name, or `default` for the default export. */
  readonly ident: string
  readonly line: number
  readonly endLine: number
  /** The line of `<ident>.toLayer(`, for an action with a handler. */
  readonly handlerLine: number | null
  /** Whether the declaration chooses between values, so a run may take only some of a body's calls. */
  readonly branches: boolean
}

export interface CallSite {
  readonly ident: string
  readonly tag: string
  readonly method: "call" | "child"
  readonly line: number
  /** The tag of the flow whose body holds this call. */
  readonly within: string | null
}

export interface Outline {
  readonly declarations: ReadonlyArray<Declaration>
  readonly calls: ReadonlyArray<CallSite>
  readonly description: string | null
}

/**
 * Blanks comments and, unless `strings` is kept, the text of string and
 * template literals, keeping every offset and newline. A template's `${}`
 * parts are code and always stay.
 */
const mask = (text: string, keep: { readonly strings: boolean } = { strings: false }): string => {
  const out = text.split("")
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== "\n") out[k] = " "
  }
  // Whether the `/` at `i` opens a regex literal, read from the code before it. When unsure it is division.
  const opensRegex = (i: number): boolean => {
    let k = i - 1
    while (k >= 0 && /\s/.test(out[k]!)) k -= 1
    if (k < 0) return true
    const before = out.slice(Math.max(0, k - 15), k + 1).join("")
    if (/[\w$]$/.test(before)) return /(?:^|[^\w$.])(?:return|typeof|case|throw|yield|await|void|else|try)$/.test(before)
    return /[(,=:[!&|?{;+\-*%~^<>]$/.test(before) && !/(?:\+\+|--|[\w$)\]]!)$/.test(before)
  }
  // The closing `/` of the regex literal opening at `i`, or -1 when there is none on its line.
  const regexEnd = (i: number): number => {
    if (!opensRegex(i)) return -1
    let inClass = false
    for (let k = i + 1; k < text.length && text[k] !== "\n"; k++) {
      if (text[k] === "\\") k += 1
      else if (text[k] === "[") inClass = true
      else if (text[k] === "]") inClass = false
      else if (text[k] === "/" && !inClass) return k
    }
    return -1
  }
  // Scans code from `i` until `stop` closes it (a template's `}`), or the end.
  const code = (from: number, stop: string | undefined): number => {
    let i = from
    let depth = 0
    while (i < text.length) {
      const two = text.slice(i, i + 2)
      const c = text[i]!
      const regex = c === "/" ? regexEnd(i) : -1
      if (two === "//") {
        const end = text.indexOf("\n", i)
        const next = end === -1 ? text.length : end
        blank(i, next)
        i = next
      } else if (two === "/*") {
        const end = text.indexOf("*/", i + 2)
        const next = end === -1 ? text.length : end + 2
        blank(i, next)
        i = next
      } else if (regex !== -1) {
        if (!keep.strings) blank(i + 1, regex)
        i = regex + 1
      } else if (c === "\"" || c === "'") {
        let k = i + 1
        while (k < text.length && text[k] !== c && text[k] !== "\n") k += text[k] === "\\" ? 2 : 1
        if (!keep.strings) blank(i + 1, k)
        i = k + 1
      } else if (c === "`") {
        let k = i + 1
        let segment = k
        while (k < text.length && text[k] !== "`") {
          if (text[k] === "\\") k += 2
          else if (text[k] === "$" && text[k + 1] === "{") {
            if (!keep.strings) blank(segment, k)
            k = code(k + 2, "}") + 1
            segment = k
          } else k += 1
        }
        if (!keep.strings) blank(segment, k)
        i = k + 1
      } else if (stop !== undefined && c === "{") {
        depth += 1
        i += 1
      } else if (stop !== undefined && c === stop) {
        if (depth === 0) return i
        depth -= 1
        i += 1
      } else i += 1
    }
    return i
  }
  code(0, undefined)
  return out.join("")
}

const lineOf = (text: string, offset: number): number => {
  let line = 1
  for (let i = 0; i < offset; i++) if (text.charCodeAt(i) === 10) line += 1
  return line
}

const columnOf = (text: string, offset: number): number => offset - (text.lastIndexOf("\n", offset - 1) + 1) + 1

/** The offset of the bracket that closes the one at `open`. */
const closing = (masked: string, open: number): number => {
  let depth = 0
  for (let i = open; i < masked.length; i++) {
    const c = masked[i]
    if (c === "(" || c === "{" || c === "[") depth += 1
    else if (c === ")" || c === "}" || c === "]") {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return masked.length - 1
}

/** Code that picks one of several values: a conditional, a short circuit or a match. */
const branch = /\b(?:if|switch|[mM]atch)\b|&&|\|\||\?\?|\?(?![.?:])/

/** Finds the flows, actions and call sites a script declares. */
export const outline = (text: string): Outline => {
  const masked = mask(text)
  const declarations: Array<Declaration> = []
  // Every `make` call is a declaration, bound to a name or not, so no tag goes unread.
  const declared = /(?:(?:(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=|export\s+default)\s*)?\b(Flow|Action)\s*\.\s*make\s*\(/g
  for (const match of masked.matchAll(declared)) {
    const open = match.index + match[0].length - 1
    const tag = /^\s*(["'])([^"'`\n]*)\1/.exec(text.slice(open + 1))
    if (tag === null) continue
    const ident = match[1] ?? (/^export\s+default/.test(match[0]) ? "default" : `anonymous:${match.index}`)
    const handler = match[1] === undefined ? null : new RegExp(`\\b${ident.replace(/\$/g, "\\$")}\\s*\\.\\s*toLayer\\s*\\(`).exec(masked)
    declarations.push({
      kind: match[2] === "Flow" ? "flow" : "action",
      tag: tag[2]!,
      ident,
      line: lineOf(text, match.index),
      endLine: lineOf(text, closing(masked, open)),
      handlerLine: handler === null ? null : lineOf(text, handler.index),
      branches: branch.test(masked.slice(open, closing(masked, open)))
    })
  }
  const byIdent = new Map(declarations.map((entry) => [entry.ident, entry]))
  const flows = declarations.filter((entry) => entry.kind === "flow")
  const calls: Array<CallSite> = []
  for (const match of masked.matchAll(/\b([A-Za-z_$][\w$]*)\s*\.\s*(call|child)\s*\(/g)) {
    const target = byIdent.get(match[1]!)
    if (target === undefined) continue
    const line = lineOf(text, match.index)
    const within = flows.find((flow) => line >= flow.line && line <= flow.endLine)
    calls.push({ ident: target.ident, tag: target.tag, method: match[2] as "call" | "child", line, within: within?.tag ?? null })
  }
  const root = declarations.find((entry) => entry.ident === "default")
  let description: string | null = null
  if (root !== undefined) {
    const lines = text.split("\n").slice(root.line - 1, root.endLine).join("\n")
    const literal = /\bdescription\s*:\s*(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/.exec(lines)?.[2]
    description = literal?.replace(/\\(["'`\\])/g, "$1") ?? null
  }
  return { declarations, calls, description }
}

/**
 * Names and forms a script may not contain. They are matched against the raw
 * text, comments and strings included: masking would let a regex literal or an
 * escape hide code from the match, and a false refusal only costs a reword.
 * They are matched again with comments blanked, since `import/**\/(x)` is code
 * the raw text does not show.
 */
const forbidden: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bimport\s*\(/g, "dynamic import"],
  [/\brequire\s*\(/g, "require"],
  [/\beval\b/g, "eval"],
  [/\bFunction\b/g, "the Function constructor"],
  [/\bglobalThis\b/g, "globalThis"],
  [/\bprocess\s*[.\[?]/g, "process"],
  [/\bconsole\s*[.\[?]/g, "console (use Effect's log)"],
  [/\bconstructor\b/g, "constructor access"],
  [/\b__proto__\b|\bprototype\b/g, "prototype access"],
  [/\bgetBuiltinModule\b/g, "getBuiltinModule"],
  [/\bimport\s*\.\s*meta\b/g, "import.meta"],
  [/@ts-(?:ignore|expect-error|nocheck)/g, "a comment that silences the compiler"],
  [/\\u/g, "a unicode escape"],
  [/\bas\s+any\b|:\s*any\b/g, "the any type"]
]

/**
 * The checks a script passes before the compiler sees it. They keep an honest
 * script inside its lane and make tags readable; they are not a sandbox. A
 * script is code in the debugger's process, and a determined one can still
 * reach the process, for example through a property key built at run time.
 * Save only scripts from an agent you would let run a shell command.
 */
export const check = (id: string, text: string): ReadonlyArray<Diagnostic> => {
  const found: Array<Diagnostic> = []
  const at = (offset: number, code: string, message: string) =>
    found.push({ line: lineOf(text, offset), column: columnOf(text, offset), code, message })
  if (!idPattern.test(id)) return [{ line: 1, column: 1, code: "invalid_id", message: "A script id is lower case letters, digits and dashes, starting with a letter, at most 40 characters" }]
  if (reservedIds.has(id)) return [{ line: 1, column: 1, code: "reserved_id", message: `"${id}" names a system command and cannot be a script id` }]
  if (new TextEncoder().encode(text).length > maxSourceBytes) return [{ line: 1, column: 1, code: "too_large", message: "A script is at most 64 KB" }]
  const masked = mask(text)
  // Specifiers are strings, so imports are read with only comments blanked. Every `from "x"` and
  // `import "x"` counts, wherever it sits and however many lines its clause spans.
  const visible = mask(text, { strings: true })
  for (const match of visible.matchAll(/\b(?:from|import)\s*(["'`])([^"'`\n]*)\1/g)) {
    const specifier = match[2]!
    const base = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0]!
    if (!allowedImports.has(base)) at(match.index, "import_refused", `A script imports only ${[...allowedImports].join(", ")}; "${specifier}" is refused`)
  }
  for (const [pattern, name] of forbidden) {
    const offsets = new Set([text, visible].flatMap((source) => [...source.matchAll(pattern)].map((match) => match.index)))
    for (const offset of offsets) at(offset, "forbidden", `A script may not use ${name}`)
  }
  // `any` in any other type position, such as `Array<any>`. Only code is read: "any" is a common word in prose.
  const reported = new Set([text, visible].flatMap((source) => [...source.matchAll(/\bas\s+any\b|:\s*any\b/g)].map((match) => match.index + match[0].length)))
  for (const match of masked.matchAll(/(?<![.\w$])any\b(?!\s*[:(])/g)) {
    if (!reported.has(match.index + match[0].length)) at(match.index, "forbidden", "A script may not use the any type")
  }
  // `Flow` and `Action` are only ever called through `make` or read through a member: a rename, an
  // import alias or a detached `make` would declare tags these checks cannot read.
  for (const match of visible.matchAll(/\b(Flow|Action)\s+as\b/g)) {
    at(match.index, "alias_refused", `Import ${match[1]!} under its own name`)
  }
  const withoutImports = masked.replace(/\bimport\b[^;"']*?\bfrom\b/g, (clause) => clause.replace(/[^\n]/g, " "))
  for (const match of withoutImports.matchAll(/\b(Flow|Action)\b(?!\s*\.)/g)) {
    at(match.index, "alias_refused", `Write ${match[1]!}.make(...) and ${match[1]!}.<member> directly; ${match[1]!} cannot be passed or renamed`)
  }
  for (const match of masked.matchAll(/\b(?:Flow|Action)\s*\.\s*make\b(?!\s*\(\s*["'])/g)) {
    at(match.index, "tag_refused", "Call make directly, with the tag as a plain string literal first")
  }
  const { declarations } = outline(text)
  const root = declarations.filter((entry) => entry.ident === "default")
  if (root.length !== 1 || root[0]!.kind !== "flow") at(0, "no_default_flow", `A script's default export is Flow.make("${id}", { ... })`)
  else if (root[0]!.tag !== id) at(0, "tag_refused", `The default flow's tag is the script id, "${id}", not "${root[0]!.tag}"`)
  const seen = new Set<string>()
  for (const entry of declarations) {
    if (!inScope(id, entry.tag)) {
      found.push({ line: entry.line, column: 1, code: "tag_refused", message: `Tag "${entry.tag}" is outside this script: use "${id}/<name>"` })
    }
    if (seen.has(entry.tag)) found.push({ line: entry.line, column: 1, code: "duplicate_tag", message: `Tag "${entry.tag}" is declared twice` })
    seen.add(entry.tag)
  }
  return found.sort((left, right) => left.line - right.line || left.column - right.column)
}

/** Whether a tag belongs to the script `id`: the id itself, or a name under it. */
export const inScope = (id: string, tag: string): boolean => tag === id || tag.startsWith(`${id}/`)

/** What an agent reads before it writes a script. */
export const guide = `A script is one VibeLang module (flow.vibe) that runs on the Smithers durable engine.

Rules
- The default export is Flow.make("<id>", { description, payload, success, error?, body }). <id> is the script id.
- Every other tag is "<id>/<name>": Action.make("<id>/compile", ...), Flow.make("<id>/build", ...).
- A body is a plan, not a program: compose steps with Step.call(payload), Child.child(payload), Node.bindPlanned(first, (result) => next), Node.all({ a, b }) and Node.andThen(first, next).
- Export every child flow (export const Build = Flow.make(...)) and export const layer = Layer.mergeAll(Step.toLayer(effect (payload) => { ... }), ...) with one handler per action.
- A flow whose steps can fail declares error: the same schema error the action declares.
- Imports: @smthrs/flow, @smthrs/plan and effect only. Effect's modules (Schema, Layer, Effect globals such as sleep, log) are in scope without imports.
- No process, console, globalThis, eval, any, dynamic import, unicode escapes or Node modules. Use Effect's log for output.
- Retries are the engine's: Action.make(tag, { retryPolicy: RetryPolicy.make({ initialMs, factor, maxMs, maxAttempts }) }); read the attempt with try Action.CurrentAttempt.

Loop
1. script save --id <id> --source <text>   returns diagnostics with line numbers until it compiles; each save that changes the text is a new revision.
2. script run --id <id> --input '<json>'   returns a runId at once; add --wait true to hold the call for up to 50 seconds for the result.
3. run show --run <runId>                 the stack, each step's source line, attempts, result and failure. Open a child with its childRunId.
4. script skill save --name <name> --script <id> --description <text> --instructions <text>   then script skill run --name <name>.

Example
import { Action, Flow, RetryPolicy } from "@smthrs/flow"
import { Node } from "@smthrs/plan"

schema error Flaky { message: string }

const Fetch = Action.make("digest/fetch", {
  payload: { topic: Schema.String },
  success: Schema.String,
  error: Flaky,
  retryPolicy: RetryPolicy.make({ initialMs: 200, factor: 2, maxMs: 1000, maxAttempts: 3 })
})

const Summarize = Action.make("digest/summarize", { payload: { text: Schema.String }, success: Schema.String })

export const Gather = Flow.make("digest/gather", {
  payload: { topic: Schema.String },
  success: Schema.String,
  error: Flaky,
  body: ({ topic }) => Fetch.call({ topic })
})

export default Flow.make("digest", {
  description: "Gather notes on a topic in a child flow, then summarize them.",
  payload: { topic: Schema.String },
  success: Schema.String,
  error: Flaky,
  body: ({ topic }) => Node.bindPlanned(Gather.child({ topic }), (text) => Summarize.call({ text }))
})

export const layer = Layer.mergeAll(
  Fetch.toLayer(effect ({ topic }) => {
    const attempt = try Action.CurrentAttempt
    if (attempt < 2) throw new Flaky({ message: "source timed out" })
    return \`notes on \${topic}\`
  }),
  Summarize.toLayer(effect ({ text }) => text.toUpperCase())
)
`
