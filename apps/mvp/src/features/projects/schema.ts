import type { Host } from "@smthrs/plugin"
import { Schema } from "effect"
import { projectId } from "./contract.ts"

export const ProjectId = Schema.String.check(
  Schema.makeFilter((value) => projectId(value) === value, { identifier: "CanonicalProjectId" }),
)
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const SafeHref = Schema.String.check(
  Schema.makeFilter((value) => value.startsWith("/") && !value.startsWith("//") && value.length <= 600, {
    identifier: "RelativeAppHref",
  }),
)

export const ProjectAttentionKind = Schema.Literals([
  "todo_failed",
  "todo_review",
  "plan_blocked",
  "agent_stalled",
])
export type ProjectAttentionKind = typeof ProjectAttentionKind.Type

export const ProjectAttentionItem = Schema.Struct({
  id: Schema.String,
  kind: ProjectAttentionKind,
  title: Schema.String,
  detail: Schema.NullOr(Schema.String),
  href: SafeHref,
  updatedAt: Schema.NullOr(Schema.String),
})
export type ProjectAttentionItem = typeof ProjectAttentionItem.Type

export const ProjectAgentState = Schema.Literals([
  "working",
  "waiting",
  "queued",
  "stalled",
  "stopping",
  "error",
])
export type ProjectAgentState = typeof ProjectAgentState.Type

export const ProjectActiveAgent = Schema.Struct({
  id: Schema.String,
  agent: Schema.String,
  state: ProjectAgentState,
  title: Schema.String,
  detail: Schema.NullOr(Schema.String),
  href: SafeHref,
  startedAt: Schema.NullOr(Schema.String),
  activityAt: Schema.NullOr(Schema.String),
})
export type ProjectActiveAgent = typeof ProjectActiveAgent.Type

export const FleetOverviewSession = Schema.Struct({
  sessionKey: Schema.String,
  project: Schema.NullOr(Schema.String),
  nodeId: Schema.String,
  harness: Schema.String,
  model: Schema.NullOr(Schema.String),
  status: Schema.Literals(["working", "waiting", "stalled", "error"]),
  title: Schema.String,
  summary: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  lastActivityAt: Schema.NullOr(Schema.String),
})
export type FleetOverviewSession = typeof FleetOverviewSession.Type

export const ProjectSummary = Schema.Struct({
  project: ProjectId,
  access: Schema.Literals(["member", "restricted", "unavailable"]),
  openTodos: Schema.NullOr(Count),
  needsAttention: Schema.NullOr(Count),
  openPlanNodes: Schema.NullOr(Count),
  attentionItems: Schema.optionalKey(Schema.Array(ProjectAttentionItem)),
  activeAgents: Schema.optionalKey(Schema.Array(ProjectActiveAgent)),
})
export type ProjectSummary = typeof ProjectSummary.Type

export const Roster = Schema.Struct({ projects: Schema.Array(ProjectId) })
export const Summaries = Schema.Struct({
  projects: Schema.Array(ProjectSummary),
  nextAfter: Schema.optionalKey(ProjectId),
  fleetSessions: Schema.optionalKey(Schema.Array(FleetOverviewSession)),
})

export const ProjectsSnapshot = Schema.Struct({
  id: Schema.Literal("projects"),
  personId: Schema.optional(Schema.String),
  status: Schema.Literals(["loading", "ready", "unavailable"]),
  projects: Schema.Array(ProjectId),
  summaries: Schema.Array(ProjectSummary),
  fleetSessions: Schema.optional(Schema.Array(FleetOverviewSession)),
  summariesPending: Schema.Boolean,
})
export type ProjectsSnapshot = typeof ProjectsSnapshot.Type

/** A refresh requested after a write settled for the account the form was opened under. */
export interface ProjectsLive extends Host.Live<ProjectsSnapshot> {
  readonly refresh: (personId: string) => void
}
