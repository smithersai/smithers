import { Badge, Button, Card, CardContent, CardHeader, CardTitle, EmptyState, RelativeTime, StatusPill } from "@smthrs/ui"
import { Link } from "@tanstack/react-router"
import { useSyncExternalStore } from "react"
import {
  buildOverviewModel,
  linkTargetOf,
  type OverviewAgentItem,
  type OverviewAttentionItem,
  type OverviewModel,
  type OverviewProjectRow,
} from "./model"
import type { ProjectsTab } from "./tab.vibe"
import "./projects.css"

const INLINE_ATTENTION_LIMIT = 3

function RouteLink({ href, className, ariaLabel, children }: {
  readonly href: string
  readonly className?: string
  readonly ariaLabel?: string
  readonly children: React.ReactNode
}) {
  const target = linkTargetOf(href)
  return (
    <Link
      to={target.to as never}
      search={target.search as never}
      className={className}
      aria-label={ariaLabel}
    >
      {children}
    </Link>
  )
}

function StatusStrip({ model, onClearFilter, filterProject }: {
  readonly model: OverviewModel
  readonly filterProject: string | null
  readonly onClearFilter: () => void
}) {
  const attentionText = model.totalAttention === 1
    ? "1 needs attention"
    : `${model.totalAttention} need attention`
  const agentsText = model.runningAgentsCount === 0
    ? "No agents running"
    : model.runningAgentsCount === 1
      ? "1 agent running"
      : `${model.runningAgentsCount} agents running`

  return (
    <div className="overview-status-strip" aria-label="Overview status">
      {model.totalAttention > 0 ? (
        <a href="#overview-attention" className="overview-stat-pill" data-tone="warn">
          <span className="overview-dot" data-tone="warn" aria-hidden="true" />
          <span>{attentionText}</span>
        </a>
      ) : !model.summariesPending ? (
        <span className="overview-stat-pill" data-tone="ok">
          <span className="overview-dot" data-tone="ok" aria-hidden="true" />
          <span>All clear</span>
        </span>
      ) : null}

      {model.runningAgentsCount > 0 ? (
        <a
          href="#overview-agents"
          className="overview-stat-pill"
          data-tone={model.agentsNeedingAttentionCount > 0 ? "warn" : "active"}
        >
          <span className="overview-dot overview-dot-pulse" data-tone={model.agentsNeedingAttentionCount > 0 ? "warn" : "active"} aria-hidden="true" />
          <span>{agentsText}</span>
          {model.agentsNeedingAttentionCount > 0 ? (
            <span className="overview-stat-sub">
              · {model.agentsNeedingAttentionCount === 1 ? "1 needs input" : `${model.agentsNeedingAttentionCount} need input`}
            </span>
          ) : null}
        </a>
      ) : !model.summariesPending ? (
        <span className="overview-stat-pill" data-tone="muted">
          <span className="overview-dot" data-tone="muted" aria-hidden="true" />
          <span>No agents running</span>
        </span>
      ) : null}

      {filterProject !== null ? (
        <Button type="button" size="sm" variant="ghost" className="overview-filter-clear" onClick={onClearFilter}>
          Filtered: {filterProject} ×
        </Button>
      ) : null}

      {model.summariesPending ? (
        <span className="overview-updating" role="status" aria-label="Updating overview">Updating…</span>
      ) : null}
    </div>
  )
}

function AttentionRow({ item }: { readonly item: OverviewAttentionItem }) {
  return (
    <RouteLink
      href={item.href}
      className="overview-row"
      ariaLabel={`${item.badge}${item.project ? ` in ${item.project}` : ""}: ${item.title}`}
    >
      <Badge variant={item.tone === "bad" ? "destructive" : "warning"} className="overview-row-badge">
        {item.badge}
      </Badge>
      {item.project !== null ? <span className="overview-row-project">{item.project}</span> : null}
      <span className="overview-row-title">{item.title}</span>
      {item.detail !== null ? <span className="overview-row-detail">{item.detail}</span> : null}
      <span className="overview-row-arrow" aria-hidden="true">→</span>
    </RouteLink>
  )
}

function AgentRow({ agent }: { readonly agent: OverviewAgentItem }) {
  const badgeVariant = agent.tone === "bad"
    ? "destructive"
    : agent.tone === "warn"
      ? "warning"
      : agent.tone === "active"
        ? "default"
        : "muted"
  return (
    <RouteLink
      href={agent.href}
      className="overview-row"
      ariaLabel={`${agent.stateWord} ${agent.agent}${agent.project ? ` on ${agent.project}` : ""}: ${agent.title}`}
    >
      <Badge variant={badgeVariant} className="overview-row-badge">
        {agent.stateWord}
      </Badge>
      {agent.project !== null ? <span className="overview-row-project">{agent.project}</span> : null}
      <span className="overview-row-agent">{agent.agent}</span>
      <span className="overview-row-title">{agent.title}</span>
      {agent.detail !== null ? <span className="overview-row-detail">{agent.detail}</span> : null}
      {agent.activityMs !== null ? (
        <span className="overview-row-time"><RelativeTime ts={agent.activityMs} /></span>
      ) : null}
      <span className="overview-row-arrow" aria-hidden="true">→</span>
    </RouteLink>
  )
}

function ProjectCard({ row, expanded, filtered, onToggleExpand, onFilter }: {
  readonly row: OverviewProjectRow
  readonly expanded: boolean
  readonly filtered: boolean
  readonly onToggleExpand: () => void
  readonly onFilter: () => void
}) {
  const { project, owner, repo, summary, pending, attentionItems, attentionCount, runningCount, isQuiet } = row
  const hasAttention = (attentionCount ?? 0) > 0
  const hasRunning = runningCount > 0
  const dotTone = hasAttention ? "warn" : hasRunning ? "active" : "muted"
  const visibleItems = expanded ? attentionItems : attentionItems.slice(0, INLINE_ATTENTION_LIMIT)
  const hiddenCount = attentionItems.length - visibleItems.length

  return (
    <Card
      className="projects-card"
      data-attention={hasAttention ? "true" : undefined}
      data-running={hasRunning ? "true" : undefined}
      data-quiet={isQuiet ? "true" : undefined}
      data-filtered={filtered ? "true" : undefined}
      aria-label={project}
    >
      <CardHeader className="projects-card-header">
        <div className="projects-card-identity">
          <span className={hasRunning && !hasAttention ? "overview-dot overview-dot-pulse" : "overview-dot"} data-tone={dotTone} aria-hidden="true" />
          <CardTitle className="projects-name" title={project}>
            <Link to="/$owner/$repo" params={{ owner, repo }} className="projects-name-link">
              {project}
            </Link>
          </CardTitle>
        </div>
        {hasRunning || hasAttention ? (
          <div className="projects-card-pills">
            {hasRunning ? (
              <Link
                to="/$owner/$repo/runs"
                params={{ owner, repo }}
                className="projects-pill projects-pill-running"
                aria-label={`${project}: ${runningCount} running`}
              >
                {runningCount} running
              </Link>
            ) : null}
            {hasAttention ? (
              <button
                type="button"
                className="projects-pill projects-pill-attention"
                aria-pressed={filtered}
                onClick={onFilter}
                aria-label={`Filter attention items for ${project}: ${attentionCount} ${attentionCount === 1 ? "needs" : "need"} attention`}
              >
                {attentionCount} attention
              </button>
            ) : null}
          </div>
        ) : null}
      </CardHeader>

      <CardContent className="projects-detail">
        {pending ? (
          <span role="status" className="sui-sr-only" aria-label="Loading project counts" />
        ) : summary?.access === "restricted" ? (
          <StatusPill status="idle" label="Member access required" />
        ) : summary?.access !== "member" ? (
          <StatusPill status="idle" label="Access and counts unavailable" />
        ) : (
          <>
            {visibleItems.length > 0 ? (
              <div className="projects-inline-attention" aria-label={`${project} items needing attention`}>
                {visibleItems.map((item) => (
                  <RouteLink key={item.id} href={item.href} className="projects-inline-item">
                    <span className="projects-inline-tag" data-tone={item.tone}>{item.badge}</span>
                    <span className="projects-inline-title">{item.title}</span>
                    <span className="projects-inline-arrow" aria-hidden="true">→</span>
                  </RouteLink>
                ))}
                {hiddenCount > 0 || (expanded && attentionItems.length > INLINE_ATTENTION_LIMIT) ? (
                  <button
                    type="button"
                    className="projects-more-toggle"
                    aria-expanded={expanded}
                    onClick={onToggleExpand}
                  >
                    {expanded ? "Show fewer" : `+${hiddenCount} more`}
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="projects-metrics">
              <Link to="/$owner/$repo/stack" params={{ owner, repo }} className="projects-metric-link">
                <span className="projects-metric-value">{summary.openTodos ?? "—"}</span>
                <span>{summary.openTodos === 1 ? "TODO" : "TODOs"}</span>
              </Link>
              <Link to="/$owner/$repo/workbench" params={{ owner, repo }} className="projects-metric-link">
                <span className="projects-metric-value">{summary.openPlanNodes ?? "—"}</span>
                <span>plan</span>
              </Link>
              {attentionCount === null ? (
                <span className="projects-metric-muted">Attention unavailable</span>
              ) : null}
            </div>
          </>
        )}

        <div className="projects-links">
          <Button asChild size="sm" variant="outline">
            <Link to="/$owner/$repo/workbench" params={{ owner, repo }} aria-label={`${project} Workbench`}>Workbench</Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link to="/$owner/$repo/runs" params={{ owner, repo }} aria-label={`${project} Runs`}>Runs</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

export function Projects({ tab }: { readonly tab: ProjectsTab }) {
  const source = tab.queries.projects
  const waitsSource = tab.queries.waits
  const uiSource = tab.queries.ui
  const [snapshot] = useSyncExternalStore(source.subscribe, source.current, source.current)
  const waits = useSyncExternalStore(waitsSource.subscribe, waitsSource.current, waitsSource.current)
  const ui = useSyncExternalStore(uiSource.subscribe, uiSource.current, uiSource.current)

  const loading = snapshot === undefined || snapshot.status === "loading"
  if (loading) return <span role="status" className="sui-sr-only" aria-label="Loading projects" />
  if (snapshot.status === "unavailable") return <EmptyState title="Projects unavailable" />

  const model = buildOverviewModel(snapshot, waits)
  const expanded = new Set(ui.expanded)
  const filterProject = ui.filterProject !== null && snapshot.projects.includes(ui.filterProject)
    ? ui.filterProject
    : null
  const visibleAttention = filterProject === null
    ? model.attention
    : model.attention.filter((item) => item.project === filterProject)
  const hasFleetSessions = (snapshot.fleetSessions?.length ?? 0) > 0

  return (
    <div className="overview-stack">
      <StatusStrip
        model={model}
        filterProject={filterProject}
        onClearFilter={() => tab.actions.filterProject(null)}
      />

      {visibleAttention.length > 0 ? (
        <div id="overview-attention" className="overview-section">
          <div className="overview-section-head">
            <h3 id="overview-attention-heading">Needs attention</h3>
            <span className="overview-section-count">{visibleAttention.length}</span>
          </div>
          <div className="overview-rows">
            {visibleAttention.map((item) => <AttentionRow key={item.id} item={item} />)}
          </div>
        </div>
      ) : null}

      {model.agents.length > 0 ? (
        <div id="overview-agents" className="overview-section">
          <div className="overview-section-head">
            <h3 id="overview-agents-heading">Running agents</h3>
            <span className="overview-section-count">{model.agents.length}</span>
            {hasFleetSessions ? (
              <Link to={"/app/fleet" as never} className="overview-section-link">Open Fleet →</Link>
            ) : null}
          </div>
          <div className="overview-rows">
            {model.agents.map((agent) => <AgentRow key={agent.id} agent={agent} />)}
          </div>
        </div>
      ) : null}

      <div className="overview-section">
        <div className="overview-section-head">
          <h3 id="overview-projects-heading">Projects</h3>
          {model.projects.length > 0 ? <span className="overview-section-count">{model.projects.length}</span> : null}
        </div>
        {model.projects.length === 0 ? (
          <EmptyState title="No saved projects" />
        ) : (
          <ul className="projects-list">
            {model.projects.map((row) => (
              <li key={row.project}>
                <ProjectCard
                  row={row}
                  expanded={expanded.has(row.project)}
                  filtered={filterProject === row.project}
                  onToggleExpand={() => tab.actions.toggleExpanded(row.project)}
                  onFilter={() => tab.actions.filterProject(row.project)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
