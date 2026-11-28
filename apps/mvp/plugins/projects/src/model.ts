import type {
  FleetOverviewSession,
  ProjectActiveAgent,
  ProjectAgentState,
  ProjectAttentionItem,
  ProjectsSnapshot,
  ProjectSummary,
} from "../../../src/features/projects/schema"

export interface WaitRow {
  readonly runId: string
  readonly version: number
  readonly execution: string
  readonly kind: "question" | "approval"
  readonly prompt: string
  readonly options: ReadonlyArray<string>
  readonly question: boolean
  readonly approval: boolean
  readonly createdAt: string
  readonly repoId: string
}

export type AttentionTone = "bad" | "warn"
export type AgentTone = "active" | "warn" | "bad" | "muted"

export interface OverviewAttentionItem {
  readonly id: string
  readonly project: string | null
  readonly badge: string
  readonly tone: AttentionTone
  readonly title: string
  readonly detail: string | null
  readonly href: string
  readonly priority: number
  readonly updatedMs: number | null
}

export interface OverviewAgentItem {
  readonly id: string
  readonly project: string | null
  readonly agent: string
  readonly state: ProjectAgentState
  readonly stateWord: string
  readonly tone: AgentTone
  readonly title: string
  readonly detail: string | null
  readonly href: string
  readonly activityMs: number | null
  readonly needsAttention: boolean
}

export interface OverviewProjectRow {
  readonly project: string
  readonly owner: string
  readonly repo: string
  readonly summary: ProjectSummary | undefined
  readonly pending: boolean
  readonly attentionItems: ReadonlyArray<OverviewAttentionItem>
  readonly attentionCount: number | null
  readonly activeAgents: ReadonlyArray<OverviewAgentItem>
  readonly runningCount: number
  readonly isQuiet: boolean
}

export interface OverviewModel {
  readonly attention: ReadonlyArray<OverviewAttentionItem>
  readonly agents: ReadonlyArray<OverviewAgentItem>
  readonly projects: ReadonlyArray<OverviewProjectRow>
  readonly totalAttention: number
  readonly runningAgentsCount: number
  readonly agentsNeedingAttentionCount: number
  readonly summariesPending: boolean
}

export interface LinkTarget {
  readonly to: string
  readonly search?: Readonly<Record<string, string>>
}

const parseMs = (iso: string | null | undefined): number | null => {
  if (iso === null || iso === undefined || iso === "") return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

/** Splits a validated relative app href into pathname and query object for TanStack Router `<Link>`. */
export function linkTargetOf(href: string): LinkTarget {
  const safe = href.startsWith("/") && !href.startsWith("//") ? href : "/app"
  const queryIndex = safe.indexOf("?")
  if (queryIndex === -1) return { to: safe }
  const to = safe.slice(0, queryIndex) || "/app"
  const params = new URLSearchParams(safe.slice(queryIndex + 1))
  const search: Record<string, string> = {}
  for (const [key, value] of params.entries()) search[key] = value
  return Object.keys(search).length > 0 ? { to, search } : { to }
}

const repoSlugFromId = (repoId: string): string | null => {
  const stripped = repoId.trim().replace(/^github\//i, "").toLowerCase()
  const parts = stripped.split("/")
  return parts.length === 2 && parts[0]!.length > 0 && parts[1]!.length > 0 ? stripped : null
}

const matchProject = (
  raw: string | null | undefined,
  savedSet: ReadonlySet<string>,
  uniqueRepoNames: ReadonlyMap<string, string>,
): string | null => {
  if (raw === null || raw === undefined) return null
  const cleaned = raw.trim().replace(/^github\//i, "").toLowerCase()
  if (cleaned === "") return null
  if (savedSet.has(cleaned)) return cleaned
  const slash = cleaned.indexOf("/")
  if (slash === -1) {
    const unique = uniqueRepoNames.get(cleaned)
    return unique ?? cleaned
  }
  return cleaned
}

const ATTENTION_META: Readonly<Record<ProjectAttentionItem["kind"], {
  readonly badge: string
  readonly tone: AttentionTone
  readonly priority: number
}>> = {
  agent_stalled: { badge: "Stalled", tone: "bad", priority: 1 },
  todo_failed: { badge: "Failed", tone: "bad", priority: 2 },
  todo_review: { badge: "Review", tone: "warn", priority: 3 },
  plan_blocked: { badge: "Plan", tone: "warn", priority: 4 },
}

const AGENT_STATE_META: Readonly<Record<ProjectAgentState, {
  readonly word: string
  readonly tone: AgentTone
  readonly priority: number
  readonly needsAttention: boolean
}>> = {
  error: { word: "Error", tone: "bad", priority: 0, needsAttention: true },
  stalled: { word: "Stalled", tone: "bad", priority: 1, needsAttention: true },
  waiting: { word: "Needs input", tone: "warn", priority: 2, needsAttention: true },
  working: { word: "Running", tone: "active", priority: 3, needsAttention: false },
  stopping: { word: "Stopping", tone: "muted", priority: 4, needsAttention: false },
  queued: { word: "Queued", tone: "muted", priority: 5, needsAttention: false },
}

const agentFromRepo = (project: string, agent: ProjectActiveAgent): OverviewAgentItem => {
  const meta = AGENT_STATE_META[agent.state]
  return {
    id: `${project}:${agent.id}`,
    project,
    agent: agent.agent,
    state: agent.state,
    stateWord: meta.word,
    tone: meta.tone,
    title: agent.title,
    detail: agent.detail,
    href: agent.href,
    activityMs: parseMs(agent.activityAt ?? agent.startedAt),
    needsAttention: meta.needsAttention,
  }
}

const agentFromFleet = (
  session: FleetOverviewSession,
  project: string | null,
): OverviewAgentItem => {
  const meta = AGENT_STATE_META[session.status]
  const hostDetail = [session.nodeId, session.summary].filter((part): part is string => part !== null && part !== "").join(" · ")
  return {
    id: `fleet:${session.sessionKey}`,
    project,
    agent: session.harness,
    state: session.status,
    stateWord: meta.word,
    tone: meta.tone,
    title: session.title,
    detail: hostDetail.length > 0 ? hostDetail.slice(0, 140) : null,
    href: "/app/fleet",
    activityMs: parseMs(session.lastActivityAt ?? session.startedAt),
    needsAttention: meta.needsAttention,
  }
}

const attentionFromFleet = (
  session: FleetOverviewSession,
  project: string | null,
): OverviewAttentionItem | null => {
  if (session.status === "working") return null
  const badge = session.status === "error" ? "Agent error" : session.status === "stalled" ? "Stalled" : "Agent waiting"
  const tone: AttentionTone = session.status === "waiting" ? "warn" : "bad"
  const priority = session.status === "waiting" ? 0 : 1
  const detailParts = [session.harness, session.nodeId, session.summary].filter(
    (part): part is string => part !== null && part !== "",
  )
  return {
    id: `fleet-attn:${session.sessionKey}`,
    project,
    badge,
    tone,
    title: session.title,
    detail: detailParts.length > 0 ? detailParts.join(" · ").slice(0, 140) : null,
    href: "/app/fleet",
    priority,
    updatedMs: parseMs(session.lastActivityAt ?? session.startedAt),
  }
}

const attentionFromWait = (wait: WaitRow): OverviewAttentionItem => {
  const project = repoSlugFromId(wait.repoId)
  const trimmedPrompt = wait.prompt.replace(/\s+/g, " ").trim()
  return {
    id: `wait:${wait.runId}:${wait.version}`,
    project,
    badge: wait.kind === "approval" ? "Approval" : "Question",
    tone: "warn",
    title: trimmedPrompt.length > 0 ? trimmedPrompt.slice(0, 140) : (wait.kind === "approval" ? "Approval requested" : "Agent question"),
    detail: "Waiting in Queue",
    href: "/app/queue",
    priority: 0,
    updatedMs: parseMs(wait.createdAt),
  }
}

const compareAttention = (left: OverviewAttentionItem, right: OverviewAttentionItem): number =>
  left.priority - right.priority ||
  (right.updatedMs ?? 0) - (left.updatedMs ?? 0) ||
  (left.project ?? "").localeCompare(right.project ?? "") ||
  left.title.localeCompare(right.title)

const compareAgents = (left: OverviewAgentItem, right: OverviewAgentItem): number =>
  AGENT_STATE_META[left.state].priority - AGENT_STATE_META[right.state].priority ||
  (right.activityMs ?? 0) - (left.activityMs ?? 0) ||
  (left.project ?? "").localeCompare(right.project ?? "") ||
  left.title.localeCompare(right.title)

export function buildOverviewModel(
  snapshot: ProjectsSnapshot | undefined,
  waits: ReadonlyArray<WaitRow>,
): OverviewModel {
  const savedProjects = snapshot?.projects ?? []
  const savedSet = new Set(savedProjects)
  const repoNameCounts = new Map<string, number>()
  const repoNameOwner = new Map<string, string>()
  for (const project of savedProjects) {
    const [, name] = project.split("/") as [string, string]
    repoNameCounts.set(name, (repoNameCounts.get(name) ?? 0) + 1)
    repoNameOwner.set(name, project)
  }
  const uniqueRepoNames = new Map<string, string>()
  for (const [name, count] of repoNameCounts) {
    if (count === 1) uniqueRepoNames.set(name, repoNameOwner.get(name)!)
  }

  const summaries = new Map<string, ProjectSummary>(
    (snapshot?.summaries ?? []).map((summary) => [summary.project, summary]),
  )

  const attentionByProject = new Map<string, Array<OverviewAttentionItem>>()
  const agentsByProject = new Map<string, Array<OverviewAgentItem>>()
  const allAttention: Array<OverviewAttentionItem> = []
  const allAgents: Array<OverviewAgentItem> = []

  const addAttention = (item: OverviewAttentionItem) => {
    allAttention.push(item)
    if (item.project !== null) {
      const list = attentionByProject.get(item.project)
      if (list !== undefined) list.push(item)
      else attentionByProject.set(item.project, [item])
    }
  }

  const addAgent = (item: OverviewAgentItem) => {
    allAgents.push(item)
    if (item.project !== null) {
      const list = agentsByProject.get(item.project)
      if (list !== undefined) list.push(item)
      else agentsByProject.set(item.project, [item])
    }
  }

  // 1. Live waiting approvals & agent questions from core/waits (ElectricSQL)
  for (const wait of waits) {
    addAttention(attentionFromWait(wait))
  }

  // 2. Per-project attention items and active repo agents
  for (const project of savedProjects) {
    const summary = summaries.get(project)
    if (summary === undefined || summary.access !== "member") continue
    for (const item of summary.attentionItems ?? []) {
      const meta = ATTENTION_META[item.kind]
      addAttention({
        id: `${project}:${item.id}`,
        project,
        badge: meta.badge,
        tone: meta.tone,
        title: item.title,
        detail: item.detail,
        href: item.href,
        priority: meta.priority,
        updatedMs: parseMs(item.updatedAt),
      })
    }
    for (const agent of summary.activeAgents ?? []) {
      addAgent(agentFromRepo(project, agent))
    }
  }

  // 3. Deployment-wide live observed sessions (admin-only, scrubbed)
  for (const session of snapshot?.fleetSessions ?? []) {
    const matched = matchProject(session.project, savedSet, uniqueRepoNames)
    addAgent(agentFromFleet(session, matched))
    const attn = attentionFromFleet(session, matched)
    if (attn !== null) addAttention(attn)
  }

  allAttention.sort(compareAttention)
  allAgents.sort(compareAgents)

  const projectRows: Array<OverviewProjectRow> = savedProjects.map((project) => {
    const [owner, repo] = project.split("/") as [string, string]
    const summary = summaries.get(project)
    const pending = snapshot?.summariesPending === true && summary === undefined
    const items = [...(attentionByProject.get(project) ?? [])].sort(compareAttention)
    const agents = [...(agentsByProject.get(project) ?? [])].sort(compareAgents)
    const extraLiveAttention = items.filter((item) => item.id.startsWith("wait:") || item.id.startsWith("fleet-attn:")).length
    const baseAttention = summary?.needsAttention ?? null
    const attentionCount = baseAttention === null
      ? (items.length > 0 ? items.length : null)
      : Math.max(baseAttention + extraLiveAttention, items.length)
    const runningCount = agents.length
    const isQuiet = !pending && (attentionCount === 0 || attentionCount === null) && runningCount === 0 && (summary?.openTodos ?? 0) === 0
    return {
      project,
      owner,
      repo,
      summary,
      pending,
      attentionItems: items,
      attentionCount,
      activeAgents: agents,
      runningCount,
      isQuiet,
    }
  })

  projectRows.sort((left, right) => {
    const leftAttn = left.attentionCount
    const rightAttn = right.attentionCount
    if (leftAttn === null && rightAttn !== null) return 1
    if (rightAttn === null && leftAttn !== null) return -1
    if (leftAttn !== null && rightAttn !== null && rightAttn !== leftAttn) return rightAttn - leftAttn
    if (right.runningCount !== left.runningCount) return right.runningCount - left.runningCount
    const leftTodos = left.summary?.openTodos ?? -1
    const rightTodos = right.summary?.openTodos ?? -1
    if (rightTodos !== leftTodos) return rightTodos - leftTodos
    return left.project.localeCompare(right.project)
  })

  const agentsNeedingAttentionCount =
    allAgents.filter((agent) => agent.needsAttention).length + waits.length

  return {
    attention: allAttention,
    agents: allAgents,
    projects: projectRows,
    totalAttention: allAttention.length,
    runningAgentsCount: allAgents.length,
    agentsNeedingAttentionCount,
    summariesPending: snapshot?.summariesPending === true,
  }
}
