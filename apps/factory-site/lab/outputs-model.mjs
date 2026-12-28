// Output ranges are UTF-16 offsets, as in String.slice. No generated code is executed here.
const LIMIT = 256 * 1024
const forbidden = new Set(["__proto__", "prototype", "constructor"])
const fields = {
  select: ["revision", "span"],
  stage: ["span", "value", "reason"],
  check: [],
  propose: [],
  export: [],
  import: ["json"],
  discard: []
}
function fail(message) {
  throw Error(message)
}
function json(value) {
  let count = 0
  function walk(v, depth) {
    if (++count > 16000 || depth > 12) fail("Input is too complex")
    if (v === null || typeof v === "boolean" || typeof v === "string") return
    if (typeof v === "number" && Number.isFinite(v)) return
    if (typeof v !== "object" || (!Array.isArray(v) && ![Object.prototype, null].includes(Object.getPrototypeOf(v))))
      fail("Use plain JSON data")
    for (const key of Reflect.ownKeys(v)) {
      if (typeof key !== "string" || forbidden.has(key)) fail("Unsafe input key")
      const d = Object.getOwnPropertyDescriptor(v, key)
      if (d.get || d.set || (!d.enumerable && key !== "length")) fail("Use plain JSON data")
      if (Array.isArray(v) && key !== "length" && !/^(0|[1-9]\d*)$/.test(key)) fail("Use dense JSON arrays")
      if (key !== "length" || !Array.isArray(v)) walk(d.value, depth + 1)
    }
    if (Array.isArray(v) && Object.keys(v).length !== v.length) fail("Use dense JSON arrays")
  }
  walk(value, 0)
  if (new TextEncoder().encode(JSON.stringify(value)).length > LIMIT) fail("Input exceeds 256 KiB")
  return value
}
function object(v, allowed, required = allowed) {
  if (!v || Array.isArray(v) || typeof v !== "object") fail("Expected an object")
  if (Object.keys(v).some((k) => !allowed.includes(k)) || required.some((k) => !Object.hasOwn(v, k))) fail("Unexpected or missing field")
}
function text(v, max, label) {
  if (typeof v !== "string" || !v.trim() || v.length > max || /[\u0000-\u001f\u007f]/u.test(v)) fail("Invalid " + label)
  return v.trim()
}
function integer(v, max) {
  if (typeof v === "string" && /^[1-9]\d{0,9}$/.test(v)) v = Number(v)
  if (!Number.isSafeInteger(v) || v < 1 || v > max) fail("Choose an integer from 1 to " + max)
  return v
}
function setup(ctx) {
  if (!ctx || !["smithers", "tevm"].includes(ctx.id) || ctx.book?.id !== ctx.id) fail("Unknown product")
  const rules = ctx.core.contracts[ctx.id]
  const keys = ctx.id === "smithers" ? ["jobs", "ceiling"] : ["chainId", "stride"]
  if (keys.some((k) => !Object.hasOwn(rules, k))) fail("Missing product rules")
  return { rules, keys, head: ctx.core.head(ctx.book) }
}
function values(v, env) {
  object(v, env.keys)
  for (const k of env.keys) if (integer(v[k], env.rules[k][2]) !== v[k]) fail("State values must be numbers")
}
function read(input, ctx) {
  json(input)
  const env = setup(ctx)
  object(input, ["version", "product", "selected", "span", "drafts", "inspections"], [])
  if (!Object.keys(input).length) return { version: 1, product: ctx.id, selected: env.head, span: "", drafts: [], inspections: [] }
  object(input, ["version", "product", "selected", "span", "drafts", "inspections"])
  if (input.version !== 1 || input.product !== ctx.id) fail("Wrong output state version or product")
  text(input.selected, 160, "revision")
  if (typeof input.span !== "string" || input.span.length > 80 || (input.span && !/^\d+:\d+:\d+:\d+$/.test(input.span)))
    fail("Invalid span")
  if (!Array.isArray(input.drafts) || input.drafts.length > 12 || !Array.isArray(input.inspections) || input.inspections.length > 6)
    fail("Output history limit exceeded")
  const ids = new Set()
  for (const d of input.drafts) {
    object(d, ["id", "base", "values", "key", "reason", "time"])
    text(d.id, 160, "draft id")
    text(d.base, 160, "draft base")
    text(d.reason, 240, "reason")
    if (!d.id.startsWith("draft:") || ids.has(d.id) || !env.keys.includes(d.key)) fail("Invalid draft")
    ids.add(d.id)
    if (typeof d.time !== "string" || !Number.isFinite(Date.parse(d.time))) fail("Invalid draft time")
    values(d.values, env)
  }
  for (const audit of input.inspections) {
    object(audit, ["revision", "executionId", "nodes", "checks"])
    text(audit.revision, 160, "inspection revision")
    text(audit.executionId, 160, "execution id")
    if (!Array.isArray(audit.nodes) || audit.nodes.length > 128 || !Array.isArray(audit.checks) || audit.checks.length > 2)
      fail("Invalid inspection")
    for (const node of audit.nodes) {
      object(node, ["profile", "path", "hash", "reused", "mappings"])
      if (
        ![0, 1].includes(node.profile) ||
        typeof node.reused !== "boolean" ||
        !Number.isInteger(node.mappings) ||
        node.mappings < 0 ||
        node.mappings > 4096
      )
        fail("Invalid file inspection")
      text(node.path, 240, "file path")
      if (typeof node.hash !== "string" || !/^[a-f0-9]{64}$/.test(node.hash)) fail("Invalid file hash")
    }
    for (const group of audit.checks) {
      if (!Array.isArray(group) || group.length > 32) fail("Invalid check group")
      for (const row of group)
        if (
          !Array.isArray(row) ||
          row.length !== 3 ||
          typeof row[0] !== "string" ||
          row[0].length > 160 ||
          row.slice(1).some((v) => !["string", "number", "boolean"].includes(typeof v))
        )
          fail("Invalid check result")
    }
  }
  return structuredClone(input)
}
function view(state, ctx, revision = state.selected) {
  const draft = state.drafts.find((d) => d.id === revision)
  const base = draft?.base ?? revision
  if (base !== ctx.book.revision && !ctx.book.accepted.includes(base)) fail("Revision unavailable; select an accepted revision")
  const stack = draft ? [{ set: draft.values }] : (ctx.core.lookup(ctx.book, base)?.stack ?? [])
  return { id: revision, base, draft: draft ?? null, stack, values: ctx.core.settings(ctx.id, stack), original: !stack.length }
}
function files(ctx, stack, original = false) {
  const groups = ctx.core.files(ctx.id, stack, original)
  if (!Array.isArray(groups) || groups.length !== 2) fail("Expected both product profiles")
  let size = 0
  for (const group of groups) {
    if (!Array.isArray(group) || group.length > 64) fail("Too many generated files")
    const paths = new Set()
    for (const file of group) {
      if (typeof file.text !== "string" || typeof file.id !== "string") fail("Invalid generated file")
      text(file.path, 240, "file path")
      if (paths.has(file.path)) fail("Duplicate output path")
      paths.add(file.path)
      size += new TextEncoder().encode(file.text).length
    }
  }
  if (size > 128 * 1024) fail("Generated output exceeds 128 KiB")
  return groups
}
function tokens(source) {
  const matches = [...source.matchAll(/\b(?:0x[\da-f]+|\d+)\b/gi)]
  const gaps = []
  let end = 0
  for (const m of matches) {
    gaps.push(source.slice(end, m.index))
    end = m.index + m[0].length
  }
  gaps.push(source.slice(end))
  return { matches, shape: JSON.stringify(gaps) }
}
function maps(ctx, selected) {
  const env = setup(ctx)
  const output = files(ctx, selected.stack, selected.original)
  const spans = []
  const probes = []
  for (const key of env.keys) {
    const n = selected.values[key],
      max = env.rules[key][2]
    for (const value of new Set([1, max, Math.max(1, n - 1), Math.min(max, n + 1)])) {
      if (value !== n) probes.push({ key, value, groups: files(ctx, [{ set: { ...selected.values, [key]: value } }]) })
    }
  }
  const generated = files(ctx, [{ set: selected.values }])
  for (let p = 0; p < output.length; p++)
    for (let f = 0; f < output[p].length; f++) {
      const file = output[p][f],
        base = tokens(file.text)
      const candidates = base.matches.map(() => new Set())
      const evidence = base.matches.map(() => [])
      // A probe is evidence only when every intervening byte agrees with this file.
      const normal = generated[p].find((s) => s.path === file.path)
      if (normal?.text === file.text)
        for (const probe of probes) {
          const otherFile = probe.groups[p].find((s) => s.path === file.path)
          if (!otherFile) continue
          const other = tokens(otherFile.text)
          if (other.shape !== base.shape) continue
          base.matches.forEach((m, i) => {
            if (m[0] !== other.matches[i][0]) candidates[i].add(probe.key)
            evidence[i].push({ key: probe.key, input: probe.value, output: other.matches[i][0] })
          })
        }
      // The authored JSON rule is mapped by its key, including pinned originals.
      if (file.id === "rules")
        for (const key of env.keys) {
          const found = [...file.text.matchAll(new RegExp('"' + key + '"\\s*:\\s*(\\d+)', "g"))]
          if (found.length === 1) {
            const start = found[0].index + found[0][0].length - found[0][1].length
            const i = base.matches.findIndex((m) => m.index === start)
            if (i >= 0) candidates[i].add(key)
          }
        }
      base.matches.forEach((m, i) => {
        if (!candidates[i].size) return
        const start = m.index,
          end = start + m[0].length
        spans.push({
          id: [p, f, start, end].join(":"),
          profile: p,
          file: f,
          path: file.path,
          node: file.id,
          start,
          end,
          text: m[0],
          keys: [...candidates[i]].sort(),
          evidence: evidence[i].filter((v) => candidates[i].has(v.key)),
          line: file.text.slice(0, start).split("\n").length
        })
      })
    }
  if (spans.length > 4096) fail("Too many mapped ranges")
  return { output, spans }
}
function impact(before, after) {
  return after.flatMap((group, profile) =>
    group.map((file) => {
      const old = before[profile].find((f) => f.path === file.path)
      return { profile, node: file.id, path: file.path, changed: old?.text !== file.text }
    })
  )
}
function diff(before, after) {
  const old = before.split("\n"),
    next = after.split("\n")
  let start = 0,
    a = old.length,
    b = next.length
  while (start < a && start < b && old[start] === next[start]) start++
  while (a > start && b > start && old[a - 1] === next[b - 1]) {
    a--
    b--
  }
  return (
    "@@ line " +
    (start + 1) +
    " @@\n" +
    old
      .slice(start, a)
      .map((s) => "- " + s)
      .concat(next.slice(start, b).map((s) => "+ " + s))
      .join("\n")
  )
}
function preview(state, ctx) {
  const selected = view(state, ctx),
    mapped = maps(ctx, selected)
  const stack = ctx.core.lookup(ctx.book, selected.base)?.stack ?? []
  const source = files(ctx, stack, !stack.length)
  return { selected, ...mapped, source, impact: impact(source, mapped.output) }
}
function response(state, message, extra = {}) {
  json(state)
  return { state, message, ...extra }
}
function human(ctx) {
  if (ctx.human !== true) fail("A maintainer must request this action")
}

export { fields, fail, json, object, text, integer, setup, values, read, view, maps, diff, preview, response, human }
