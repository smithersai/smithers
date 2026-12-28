import { Schema } from "effect"

const prose = (max: number) => Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(max))
const question = prose(300)
/**
 * Limits on what a model writes are three times what its prompt asks for. A model cannot count characters, and a reply
 * that runs a little over is worth more than the pass it would otherwise cost.
 */
const asked = prose(900)
const priority = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 }))
export const Request = Schema.Struct({
  topic: question,
  maxResearchers: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 100 })),
  /** Days before a closed question is searched again. Zero searches on every pass. Absent only rereads the cited pages. */
  revisitDays: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 365 })))
})
export type Request = typeof Request.Type

export const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim()
export const Plan = Schema.Struct({
  briefs: Schema.Array(asked).check(Schema.isMinLength(1), Schema.isMaxLength(20))
})
export type Plan = typeof Plan.Type

const Source = prose(1024).check(Schema.makeFilter((value) => {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return url.protocol === "https:" && !url.username && !url.password && url.hostname.includes(".")
}))
export const Finding = Schema.Struct({
  claim: prose(1440),
  url: Source,
  evidence: prose(1080),
  /** The passage that supports the claim, copied from the page. Without one the finding cannot support an answer. */
  quote: Schema.optionalKey(prose(600)),
  relevance: priority,
  strength: priority
})
export type Finding = typeof Finding.Type
export const Report = Schema.Struct({ findings: Schema.Array(Finding).check(Schema.isMaxLength(3)) })
export type Report = typeof Report.Type

export const Review = Schema.Struct({
  summary: prose(5400),
  decision: Schema.Literals(["direct", "branch", "prune", "finish"]),
  reason: prose(1200),
  priority,
  children: Schema.Array(Schema.Struct({ question: asked, priority })).check(Schema.isMaxLength(12))
})
export type Review = typeof Review.Type
export const Lead = Schema.Struct({
  id: Schema.Int,
  parent: Schema.NullOr(Schema.Int),
  question: asked,
  priority,
  status: Schema.Literals(["open", "waiting", "pruned", "finished"]),
  passes: Schema.Int,
  last: Schema.Int,
  dry: Schema.Int,
  summary: Schema.String,
  reason: Schema.String
})
export type Lead = typeof Lead.Type
export const Tree = Schema.Struct({ round: Schema.Int, leads: Schema.Array(Lead) })
export type Tree = typeof Tree.Type

export const seed = (topic: string): Tree => ({
  round: 0,
  leads: [newLead(0, null, topic, 5, 0)]
})

const newLead = (id: number, parent: number | null, question: string, priority: number, round: number): Lead => ({
  id,
  parent,
  question,
  priority,
  status: "open",
  passes: 0,
  last: round,
  dry: 0,
  summary: "",
  reason: ""
})

/** Give a waiting lead one point per round so a deep dive cannot starve its siblings. */
export const next = (tree: Tree): Lead | undefined =>
  tree.leads
    .filter((lead) => lead.status === "open")
    .sort((a, b) => (b.priority - b.last) - (a.priority - a.last) || a.id - b.id)[0]

export const lenses = [
  "Find primary sources, specifications and first-party documentation.",
  "Investigate concrete deployments and independent user experience.",
  "Seek measurements, costs, scale and reproducible comparisons.",
  "Find counterexamples, limitations, abandoned approaches and dissent.",
  "Trace recent changes, adjacent fields and overlooked alternatives."
] as const

/** Ten distinct briefs keep a full pass broad. A smaller pass asks only what its researchers can cover. */
export const briefsFor = (maxResearchers: number) => {
  const most = Math.ceil(maxResearchers / lenses.length)
  return { least: Math.min(10, most), most }
}

const reopenings = {
  lost: "A passage the answer relied on is no longer on its page.",
  due: "The question was due for another look."
}

/** Puts a closed question back in the queue. Its history and summary stay. */
export const reopen = (tree: Tree, why: keyof typeof reopenings): Lead => ({
  ...tree.leads[0]!,
  status: "open",
  dry: 0,
  reason: reopenings[why]
})

/** Whether the lead was reopened and no pass has reviewed it since. */
export const revisiting = (lead: Lead) => Object.values(reopenings).includes(lead.reason)

export const assignments = (plan: { readonly briefs: readonly string[] }, maxResearchers: number) =>
  plan.briefs.flatMap((brief) => lenses.map((lens) => ({ brief, lens }))).slice(0, maxResearchers)

export const canonicalUrl = (source: string) => {
  const url = new URL(source)
  url.hash = ""
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.*|gclid|fbclid)$/i.test(key)) url.searchParams.delete(key)
  }
  url.searchParams.sort()
  return url.href
}

/** Scores are comparable across runs. Repeated sightings of the same source add no points. */
export const rank = (finding: Finding) => 12 * finding.relevance + 8 * finding.strength

export interface Progress {
  readonly fresh: number
  readonly failed: number
}

export const childrenOf = (tree: Tree, id: number) => tree.leads.filter((lead) => lead.parent === id)

/**
 * Apply one planner's verdict. Only the lead actually researched earns a pass.
 * Parents are reviewed bottom-up once their last active child closes.
 */
export const apply = (tree: Tree, id: number, review: Review, progress?: Progress) => {
  const before = tree.leads[id]!
  const leads = [...tree.leads]
  const round = tree.round + (progress ? 1 : 0)
  const dry = !progress ? before.dry : progress.fresh ? 0 : progress.failed ? before.dry : before.dry + 1
  const exhausted = progress !== undefined && dry >= 2
  const seen = new Set(leads.map((lead) => normalize(lead.question)))
  if (!exhausted && review.decision === "branch") {
    for (const child of review.children.slice(0, 4)) {
      const key = normalize(child.question)
      if (seen.has(key)) continue
      seen.add(key)
      leads.push(newLead(leads.length, id, child.question, child.priority, round))
    }
  }
  const branched = leads.length > tree.leads.length
  const status = exhausted || review.decision === "prune" ?
    "pruned"
    : branched
    ? "waiting"
    : review.decision === "finish"
    ? "finished"
    : "open"
  leads[id] = {
    ...before,
    last: round,
    passes: before.passes + (progress ? 1 : 0),
    dry,
    status,
    priority: review.priority,
    summary: review.summary,
    reason: exhausted ?
      "Two complete passes added no new evidence."
      : review.decision === "branch" && !branched
      ? "All proposed leads already exist."
      : review.reason
  }
  const updated: Tree = { round, leads }
  const parent = before.parent
  const ready = parent !== null &&
    childrenOf(updated, parent).every((child) => child.status === "pruned" || child.status === "finished")
  return { tree: updated, parent: ready ? parent : null }
}
