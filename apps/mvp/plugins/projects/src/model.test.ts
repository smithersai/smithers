import { expect, test } from "vitest"
import type { ProjectsSnapshot } from "../../../src/features/projects/schema"
import { buildOverviewModel, linkTargetOf, type WaitRow } from "./model"

test("linkTargetOf parses relative paths and query parameters safely", () => {
  expect(linkTargetOf("/smithersai/smithers/workbench?pane=plan&node=node-1")).toEqual({
    to: "/smithersai/smithers/workbench",
    search: { pane: "plan", node: "node-1" },
  })
  expect(linkTargetOf("/app/queue")).toEqual({ to: "/app/queue" })
  expect(linkTargetOf("https://evil.example/steal")).toEqual({ to: "/app" })
  expect(linkTargetOf("//evil.example/steal")).toEqual({ to: "/app" })
  expect(linkTargetOf("/app/fleet?")).toEqual({ to: "/app/fleet" })
})

test("buildOverviewModel merges repo attention items, live waits, active repo agents, and fleet sessions", () => {
  const snapshot: ProjectsSnapshot = {
    id: "projects",
    personId: "will",
    status: "ready",
    projects: ["smithersai/smithers", "smithersai/vibelang", "evmts/voltaire"],
    summaries: [
      {
        project: "smithersai/smithers",
        access: "member",
        openTodos: 2,
        needsAttention: 2,
        openPlanNodes: 10,
        attentionItems: [
          {
            id: "todo:1",
            kind: "todo_failed",
            title: "T14: Fix auth callback",
            detail: "Implementation failed",
            href: "/smithersai/smithers/stack/14",
            updatedAt: "2026-11-28T10:00:00.000Z",
          },
          {
            id: "plan:p1",
            kind: "plan_blocked",
            title: "Approve plugin interface",
            detail: "Plan · M1",
            href: "/smithersai/smithers/workbench?pane=plan&node=p1",
            updatedAt: null,
          },
        ],
        activeAgents: [
          {
            id: "run:r1",
            agent: "codex",
            state: "working",
            title: "T15: Build overview",
            detail: "nyc-01",
            href: "/smithersai/smithers/runs/r1",
            startedAt: "2026-11-28T09:50:00.000Z",
            activityAt: "2026-11-28T10:02:00.000Z",
          },
        ],
      },
      {
        project: "smithersai/vibelang",
        access: "member",
        openTodos: 1,
        needsAttention: 1,
        openPlanNodes: 2,
        attentionItems: [
          {
            id: "todo:2",
            kind: "todo_review",
            title: "T3: Add match exhaustiveness",
            detail: "PR #88 ready",
            href: "/smithersai/vibelang/pull/88",
            updatedAt: "2026-11-28T09:00:00.000Z",
          },
        ],
      },
      {
        project: "evmts/voltaire",
        access: "member",
        openTodos: 0,
        needsAttention: 0,
        openPlanNodes: 4,
      },
    ],
    fleetSessions: [
      {
        sessionKey: "sess-1",
        project: "vibelang",
        nodeId: "nyc-01",
        harness: "claude",
        model: "claude-opus",
        status: "waiting",
        title: "Need schema confirmation",
        summary: "Waiting for answer",
        startedAt: "2026-11-28T09:30:00.000Z",
        lastActivityAt: "2026-11-28T10:05:00.000Z",
      },
      {
        sessionKey: "sess-2",
        project: "smithersai/smithers",
        nodeId: "nyc-02",
        harness: "claude",
        model: "claude-opus",
        status: "working",
        title: "Investigating cache",
        summary: null,
        startedAt: "2026-11-28T09:40:00.000Z",
        lastActivityAt: "2026-11-28T10:04:00.000Z",
      },
    ],
    summariesPending: false,
  }

  const waits: ReadonlyArray<WaitRow> = [
    {
      runId: "wait-1",
      version: 1,
      execution: "exec-1",
      kind: "approval",
      prompt: "Approve production deploy?",
      options: [],
      question: false,
      approval: true,
      createdAt: "2026-11-28T10:06:00.000Z",
      repoId: "github/smithersai/smithers",
    },
  ]

  const model = buildOverviewModel(snapshot, waits)

  // Urgent waits & waiting agents appear first in global attention.
  expect(model.totalAttention).toBe(5)
  expect(model.attention.map((item) => [item.badge, item.project, item.href])).toEqual([
    ["Approval", "smithersai/smithers", "/app/queue"],
    ["Agent waiting", "smithersai/vibelang", "/app/fleet"],
    ["Failed", "smithersai/smithers", "/smithersai/smithers/stack/14"],
    ["Review", "smithersai/vibelang", "/smithersai/vibelang/pull/88"],
    ["Plan", "smithersai/smithers", "/smithersai/smithers/workbench?pane=plan&node=p1"],
  ])

  // Running & waiting agents merged and sorted with waiting first.
  expect(model.runningAgentsCount).toBe(3)
  expect(model.agentsNeedingAttentionCount).toBe(2) // 1 waiting fleet session + 1 core/waits row
  expect(model.agents.map((agent) => [agent.stateWord, agent.project, agent.agent])).toEqual([
    ["Needs input", "smithersai/vibelang", "claude"],
    ["Running", "smithersai/smithers", "claude"],
    ["Running", "smithersai/smithers", "codex"],
  ])

  // Projects sorted by combined attention count, then running agents, then open TODOs.
  expect(model.projects.map((row) => [row.project, row.attentionCount, row.runningCount, row.isQuiet])).toEqual([
    ["smithersai/smithers", 3, 2, false],
    ["smithersai/vibelang", 2, 1, false],
    ["evmts/voltaire", 0, 0, true],
  ])
})
