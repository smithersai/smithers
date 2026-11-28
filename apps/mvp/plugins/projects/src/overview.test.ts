// @vitest-environment happy-dom
import type { Host } from "@smthrs/plugin"
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { expect, test } from "vitest"
import type { ProjectsSnapshot } from "../../../src/features/projects/schema"
import type { WaitRow } from "./model"
import { Projects } from "./Projects"
import type { OverviewUiState, ProjectsTab } from "./tab.vibe"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function makeLive<A>(initial: ReadonlyArray<A>): Host.Live<A> {
  let rows = initial
  const listeners = new Set<() => void>()
  return {
    current: () => rows,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

function makeTab(snapshot: ProjectsSnapshot, waits: ReadonlyArray<WaitRow>): ProjectsTab {
  let uiState: OverviewUiState = { expanded: [], filterProject: null }
  const uiListeners = new Set<() => void>()
  const emit = () => { for (const listener of uiListeners) listener() }
  return {
    queries: {
      projects: makeLive([snapshot]),
      waits: makeLive(waits),
      ui: {
        current: () => uiState,
        subscribe: (listener) => {
          uiListeners.add(listener)
          return () => { uiListeners.delete(listener) }
        },
      },
    },
    actions: {
      toggleExpanded: (project) => {
        uiState = {
          ...uiState,
          expanded: uiState.expanded.includes(project)
            ? uiState.expanded.filter((item) => item !== project)
            : [...uiState.expanded, project],
        }
        emit()
      },
      filterProject: (project) => {
        uiState = { ...uiState, filterProject: uiState.filterProject === project ? null : project }
        emit()
      },
    },
  }
}

async function renderProjects(tab: ProjectsTab) {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  const rootRoute = createRootRoute({ component: () => createElement(Projects, { tab }) })
  const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: "/app", component: () => null })
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/app"] }),
  })
  await router.load()
  await act(async () => {
    root.render(createElement(RouterProvider, { router }))
  })
  return {
    container,
    cleanup: async () => {
      await act(async () => { root.unmount() })
      container.remove()
    },
  }
}

test("Overview renders clickable attention items, project filter, inline expand, and live running agents", async () => {
  const snapshot: ProjectsSnapshot = {
    id: "projects",
    personId: "will",
    status: "ready",
    projects: ["smithersai/smithers", "smithersai/vibelang"],
    summaries: [
      {
        project: "smithersai/smithers",
        access: "member",
        openTodos: 4,
        needsAttention: 4,
        openPlanNodes: 10,
        attentionItems: [
          { id: "todo:1", kind: "todo_failed", title: "T1: Fix deploy", detail: "Failed", href: "/smithersai/smithers/stack/1", updatedAt: null },
          { id: "todo:2", kind: "todo_review", title: "T2: Merge PR", detail: "PR #12 ready", href: "/smithersai/smithers/pull/12", updatedAt: null },
          { id: "plan:n1", kind: "plan_blocked", title: "Review spec A", detail: "Plan · M0", href: "/smithersai/smithers/workbench?pane=plan&node=n1", updatedAt: null },
          { id: "plan:n2", kind: "plan_blocked", title: "Review spec B", detail: "Plan · M1", href: "/smithersai/smithers/workbench?pane=plan&node=n2", updatedAt: null },
        ],
        activeAgents: [
          { id: "run:r1", agent: "codex", state: "working", title: "T5: Run tests", detail: "nyc-01", href: "/smithersai/smithers/runs/r1", startedAt: null, activityAt: null },
        ],
      },
      {
        project: "smithersai/vibelang",
        access: "member",
        openTodos: 1,
        needsAttention: 1,
        openPlanNodes: 2,
        attentionItems: [
          { id: "todo:3", kind: "todo_review", title: "T9: Parser fix", detail: "PR #3 ready", href: "/smithersai/vibelang/pull/3", updatedAt: null },
        ],
      },
    ],
    summariesPending: false,
  }

  const tab = makeTab(snapshot, [])
  const { container, cleanup } = await renderProjects(tab)
  try {
    // Status strip summarizes attention and running agents.
    expect(container.textContent).toContain("5 need attention")
    expect(container.textContent).toContain("1 agent running")

    // Top Needs attention list has direct clickable links for every item.
    const attentionSection = container.querySelector("#overview-attention")!
    const links = Array.from(attentionSection.querySelectorAll("a"))
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/smithersai/smithers/stack/1",
      "/smithersai/smithers/pull/12",
      "/smithersai/vibelang/pull/3",
      "/smithersai/smithers/workbench?pane=plan&node=n1",
      "/smithersai/smithers/workbench?pane=plan&node=n2",
    ])

    // Running agents section links straight to the live run.
    const agentsSection = container.querySelector("#overview-agents")!
    expect(agentsSection.querySelector("a")?.getAttribute("href")).toBe("/smithersai/smithers/runs/r1")

    // Project card shows first 3 inline attention items + "+1 more" expand toggle.
    const moreButton = container.querySelector(".projects-more-toggle") as HTMLButtonElement
    expect(moreButton.textContent).toBe("+1 more")
    await act(async () => { moreButton.click() })
    expect(container.querySelector(".projects-more-toggle")?.textContent).toBe("Show fewer")

    // Clicking the vibelang attention pill filters the top Needs attention section.
    const filterBtn = container.querySelector('button[aria-label*="smithersai/vibelang"]') as HTMLButtonElement
    await act(async () => { filterBtn.click() })
    expect(Array.from(container.querySelectorAll("#overview-attention a")).map((a) => a.getAttribute("href"))).toEqual([
      "/smithersai/vibelang/pull/3",
    ])

    // Clicking the clear filter chip restores all items.
    const clearBtn = container.querySelector(".overview-filter-clear") as HTMLButtonElement
    await act(async () => { clearBtn.click() })
    expect(container.querySelectorAll("#overview-attention a")).toHaveLength(5)
  } finally {
    await cleanup()
  }
})

test("Overview clearly shows All clear and No agents running when idle", async () => {
  const snapshot: ProjectsSnapshot = {
    id: "projects",
    personId: "will",
    status: "ready",
    projects: ["evmts/voltaire"],
    summaries: [
      { project: "evmts/voltaire", access: "member", openTodos: 0, needsAttention: 0, openPlanNodes: 4 },
    ],
    summariesPending: false,
  }
  const { container, cleanup } = await renderProjects(makeTab(snapshot, []))
  try {
    expect(container.textContent).toContain("All clear")
    expect(container.textContent).toContain("No agents running")
    expect(container.querySelector("#overview-attention")).toBeNull()
    expect(container.querySelector("#overview-agents")).toBeNull()
  } finally {
    await cleanup()
  }
})
