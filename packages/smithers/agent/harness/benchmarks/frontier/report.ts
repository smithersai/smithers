import { readFileSync, realpathSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { createHash } from "node:crypto"

type Batch = {
  name: string
  start: number
  n: number
  missed: number[]
  tokens: number
  promptHash: string
  answerHash: string
}
export type Run = {
  version: number
  model: string
  effort: string
  sizes: Record<string, number>
  batches: Batch[]
  observed?: string
  job?: string
}
type Reference = { title: string; family: string; url?: string; method?: string; scores: [string, number][] }
type Sources = { suites: Record<string, Reference>; bbh: { revision: string; scores: Record<string, [number, number]> } }
const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8")
const refs: Sources = JSON.parse(read("references.json"))
const labels: Record<string, string> = {
  logical_deduction_seven_objects: "Logical deduction · 7 objects",
  tracking_shuffled_objects_seven_objects: "Tracking · 7 objects",
  multistep_arithmetic_two: "Multi-step arithmetic · 2",
  reasoning_about_colored_objects: "Colored objects",
  disambiguation_qa: "Disambiguation QA"
}
const sizes: Record<string, number> = {
  aime25: 30, crux: 800, gsm8k: 1319, affected: 40, retries: 40,
  "cell-filter": 10, "cell-group": 10, "cell-deduplicate": 10, "cell-join": 10, "cell-tags": 10,
  ...Object.fromEntries(Object.keys(refs.bbh.scores).map(k => [k, k === "penguins_in_a_table" ? 146 : 250]))
}

function reference(key: string) {
  if (key in refs.bbh.scores) {
    const title = labels[key] ?? key[0]!.toUpperCase() + key.slice(1).replaceAll("_", " ")
    const scores = refs.bbh.scores[key]!
    const runs = ["cot", "direct"].map((mode, i) => ({
      model: i === 0 ? "Codex · CoT" : "Codex · direct",
      score: scores[i]!,
      method: "code-davinci-002 · few-shot accuracy",
      url: `https://github.com/suzgunmirac/BIG-Bench-Hard/blob/${refs.bbh.revision}/code-davinci-002-outputs/code-davinci-002-${mode}/${key}_few_shot_template_0-255000_eval_metrics.jsonl`
    }))
    return { title, family: "BIG-Bench Hard", runs }
  }
  const { title, family, url, method, scores } = refs.suites[key]!
  return { title, family, runs: scores.map(([model, score]) => ({ model, score, url, method })) }
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid or overlapping benchmark receipts")
}

// The complete snapshot doubles as the ordered prompt manifest. Pin only
// identities, so new scores from the same protocol remain comparable.
const baseline: Run = JSON.parse(read("latest.json"))
const identity = (b: Batch) => [b.name, b.start, b.n, b.promptHash]
const manifest = baseline.batches.map(identity)
check(createHash("sha256").update(JSON.stringify(manifest)).digest("hex") ===
  "442ad5e411d7e54e3238a142d9f67ab90a8f0adbe285635a8cb2486fcb661813")
const planned = new Set(manifest.map(row => JSON.stringify(row)))

export function summarize(run: Run) {
  check(run.version === 1 && typeof run.model === "string" && run.model && typeof run.effort === "string" && run.effort)
  check(run.batches.length && Object.keys(run.sizes).length === Object.keys(sizes).length)
  const seen = new Set<string>()
  for (const [name, size] of Object.entries(sizes)) check(run.sizes[name] === size)
  for (const b of run.batches) {
    check(planned.has(JSON.stringify(identity(b))))
    check(Object.hasOwn(sizes, b.name) && Number.isSafeInteger(b.n) && b.n > 0)
    check(Number.isSafeInteger(b.start) && b.start >= 0 && b.start + b.n <= sizes[b.name]!)
    check(Number.isSafeInteger(b.tokens) && b.tokens >= 0 && Array.isArray(b.missed))
    check([b.promptHash, b.answerHash].every(h => /^[a-f0-9]{64}$/.test(h)))
    check(new Set(b.missed).size === b.missed.length)
    check(b.missed.every(i => Number.isInteger(i) && i >= b.start && i < b.start + b.n))
    for (let i = b.start; i < b.start + b.n; i++) {
      const id = b.name + "/" + i
      check(!seen.has(id))
      seen.add(id)
    }
  }
  const keys = [...new Set(Object.keys(sizes).map(k => k.startsWith("cell-") ? "cell" : k))]
  const rows = keys.flatMap(key => {
    const names = Object.keys(sizes).filter(k => key === "cell" ? k.startsWith("cell-") : k === key)
    const batches = run.batches.filter(b => names.includes(b.name))
    if (!batches.length) return []
    const count = batches.reduce((n, b) => n + b.n, 0)
    const total = names.reduce((n, k) => n + sizes[k]!, 0)
    const missed = batches.flatMap(b => b.missed.map(i => b.name + "/" + i))
    const tokens = batches.reduce((n, b) => n + b.tokens, 0)
    const parts = names.map(name => {
      const group = batches.filter(b => b.name === name)
      const total = sizes[name]!
      const pending = Array.from({ length: total }, (_, i) => i).filter(i => !seen.has(name + "/" + i))
      return { name, total, pending, count: total - pending.length, misses: group.flatMap(b => b.missed).length }
    })
    return [{ key, ...reference(key), count, total, missed, tokens, parts, calls: batches.length,
      score: 100 * (count - missed.length) / count }]
  })
  return { model: run.model, effort: run.effort, observed: run.observed, job: run.job, rows }
}

export function render(runs: Run[]) {
  const data = JSON.stringify(runs.map(summarize)).replaceAll("<", "\\u003c")
  const fonts = "../../../../../ci/scripts/site/fonts/"
  const faces = ["Geist", "GeistMono"].map(family => {
    const bytes = readFileSync(new URL(fonts + family + ".woff2", import.meta.url))
    return `@font-face{font-family:${family};src:url(data:font/woff2;base64,${bytes.toString("base64")});font-weight:100 900;font-display:swap}`
  })
  return read("viewer.html").replace("/* FONTS */", () => "/* " + read(fonts + "OFL.txt") + " */\n" + faces.join("\n"))
    .replace("/* PAPER */", () => read("../../../../ui/design/paper.css"))
    .replace("<!-- MARK -->", () => read("../../../../../../apps/mvp/scripts/factory/web/mark.svg"))
    .replace("/* RUNS */", () => data)
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [out, ...files] = process.argv.slice(2)
  if (!out) throw new Error("Usage: node report.ts report.html [run.json ...]")
  const runs: Run[] = files.length ? files.map(f => JSON.parse(readFileSync(f, "utf8"))) : [baseline]
  const html = render(runs)
  writeFileSync(out, html)
  console.log(out, createHash("sha256").update(html).digest("hex"))
}
