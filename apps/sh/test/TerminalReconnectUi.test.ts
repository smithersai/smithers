import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Story } from "@effect/ui/testing"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { App, AppMessage, LoadSession, OpenWorkspaceForRoute, StopSandboxCmd } from "../src/ui/App.ts"
import { TerminalMountEvent } from "../src/ui/TerminalMount.ts"
import { AppRoute } from "../src/ui/routes.ts"

const user = { id: "dev:will", login: "will", role: "maintainer" as const, avatarUrl: "" }
const quota = { activeSandboxes: 1, maxSandboxes: 2, forksToday: 0, maxForksPerDay: 10, computeMinutesToday: 0, maxComputeMinutesPerDay: 100, unlimited: false }
const lease = { driver: { type: "human" as const, id: user.id, label: "will" }, viewers: [], acquiredAt: 1 }
const sandbox = { id: "terminal-one", kind: "empty" as const, repo: null, branch: "shell", isMain: false, parentSandboxId: null, ownerId: user.id, ownerLogin: "will", status: "ready" as const, headCommit: null, commits: [], lease, createdAt: 1, updatedAt: 1 }
const setup = Effect.gen(function* () {
  const route = AppRoute.App()
  const story = yield* Story.make(App, { route })
  story.resolve(LoadSession, AppMessage.SessionLoaded({ info: { authenticated: true, authMode: "dev", quota, user } }))
    .resolve(OpenWorkspaceForRoute, AppMessage.WorkspaceLoaded({ routeVersion: 0, activeSandbox: sandbox, sandboxes: [sandbox], changesets: [], quota }))
  return story
})

describe("terminal attachment authority", () => {
  it("drops driver authority immediately and requires a fresh lease after deliberate reconnect", () => {
    Effect.gen(function* () {
      const story = yield* setup
      const attachmentId = story.current.model.terminalAttachment
      const frame = (event: TerminalMountEvent, id = attachmentId) => AppMessage.TerminalEvent({ sandboxId: sandbox.id, routeVersion: 0, attachmentId: id, event })
      story.send(frame(TerminalMountEvent.Connected()))
        .send(frame(TerminalMountEvent.LeaseUpdated({ lease, youAreDriver: true, canDrive: true })))
      expect(story.current.model.youAreDriver).toBe(true)
      story.send(frame(TerminalMountEvent.Disconnected()))
      expect(story.current.model.connected).toBe(false)
      expect(story.current.model.youAreDriver).toBe(false)
      expect(story.current.model.canDrive).toBe(false)
      const before = story.current.model.driverCommandSeq
      story.send(AppMessage.ClickedClaimDriver()).send(AppMessage.ClickedReleaseDriver())
      expect(story.current.model.driverCommandSeq).toBe(before)
      story.send(AppMessage.ClickedReconnect()).send(AppMessage.ClickedReconnect())
      const reattached = story.current.model.terminalAttachment
      expect(reattached).toBe(attachmentId + 1)
      story.send(frame(TerminalMountEvent.LeaseUpdated({ lease, youAreDriver: true, canDrive: true })))
      expect(story.current.model.youAreDriver).toBe(false)
      story.send(frame(TerminalMountEvent.Connected(), reattached))
      expect(story.current.model.youAreDriver).toBe(false)
      story.send(frame(TerminalMountEvent.LeaseUpdated({ lease, youAreDriver: false, canDrive: false }), reattached))
      expect(story.current.model.youAreDriver).toBe(false)
      expect(story.current.model.canDrive).toBe(false)
      story.expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("retains charged stopping metadata and offers one deliberate authorized stop retry", () => {
    Effect.gen(function* () {
      const story = yield* setup
      story.send(AppMessage.ClickedStopSandbox({ sandboxId: sandbox.id }))
        .keepPending(StopSandboxCmd)
        .send(AppMessage.ClickedStopSandbox({ sandboxId: sandbox.id }))
        .expectExact(StopSandboxCmd.make({ sandboxId: sandbox.id, routeVersion: 0 }))
        .resolve(StopSandboxCmd, AppMessage.SandboxStopFailed({ sandboxId: sandbox.id, routeVersion: 0, sandbox: { ...sandbox, status: "stopping" }, message: "Checkpoint unavailable. Retry stop." }))
      expect(story.current.model.sandboxes[0]?.status).toBe("stopping")
      expect(story.current.model.quota).toEqual(quota)
      expect(story.current.model.activeSandboxId).toBe(sandbox.id)
      const attachmentId = story.current.model.terminalAttachment
      story.send(AppMessage.ClickedReconnect()).send(AppMessage.ClickedFork()).expectNone()
      expect(story.current.model.terminalAttachment).toBe(attachmentId)
      story.send(AppMessage.ClickedStopSandbox({ sandboxId: sandbox.id }))
        .expectExact(StopSandboxCmd.make({ sandboxId: sandbox.id, routeVersion: 0 }))
        .resolve(StopSandboxCmd, AppMessage.SandboxStopped({ sandboxId: sandbox.id, routeVersion: 0, quota: { ...quota, activeSandboxes: 0 } }))
        .expectNone()
      expect(story.current.model.sandboxes).toEqual([])
      expect(story.current.model.stopRequests).toEqual([])
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("shows stopping and an authorized Retry stop without offering terminal reconnect", () => {
    Effect.gen(function* () {
      const route = AppRoute.App()
      const scene = yield* HtmlScene.make(App, { route })
      scene.resolve(LoadSession, AppMessage.SessionLoaded({ info: { authenticated: true, authMode: "dev", quota, user } }))
        .resolve(OpenWorkspaceForRoute, AppMessage.WorkspaceLoaded({ routeVersion: 0, activeSandbox: { ...sandbox, status: "stopping" }, sandboxes: [{ ...sandbox, status: "stopping" }], changesets: [], quota }))
        .expect(HtmlLocator.role("status")).toHaveText("Stopping")
        .expect(HtmlLocator.role("button", { name: "Reconnect" })).toBeAbsent()
        .click(HtmlLocator.role("button", { name: "Retry stop" }))
        .expectExact(StopSandboxCmd.make({ sandboxId: sandbox.id, routeVersion: 0 }))
        .resolve(StopSandboxCmd, AppMessage.SandboxStopFailed({ sandboxId: sandbox.id, routeVersion: 0, sandbox: { ...sandbox, status: "stopping" }, message: "Checkpoint unavailable. Retry stop." }))
        .expect(HtmlLocator.role("button", { name: "Retry stop" })).toBeDisabled(false)
        .expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("does not expose stop retry to another sandbox's unprivileged viewer", () => {
    Effect.gen(function* () {
      const route = AppRoute.App()
      const scene = yield* HtmlScene.make(App, { route })
      scene.resolve(LoadSession, AppMessage.SessionLoaded({ info: { authenticated: true, authMode: "dev", quota, user: { ...user, id: "dev:alice", login: "alice", role: "user" } } }))
        .resolve(OpenWorkspaceForRoute, AppMessage.WorkspaceLoaded({ routeVersion: 0, activeSandbox: { ...sandbox, status: "stopping" }, sandboxes: [{ ...sandbox, status: "stopping" }], changesets: [], quota }))
        .expect(HtmlLocator.role("status")).toHaveText("Stopping")
        .expect(HtmlLocator.role("button", { name: "Retry stop" })).toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "Reconnect" })).toBeAbsent()
        .expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("keeps a lost terminal read-only without marking its durable sandbox stopped", () => {
    Effect.gen(function* () {
      const story = yield* setup
      const attachmentId = story.current.model.terminalAttachment
      story.send(AppMessage.TerminalEvent({ sandboxId: sandbox.id, routeVersion: 0, attachmentId, event: TerminalMountEvent.SessionEnded({ message: "Terminal session ended." }) }))
      expect(story.current.model.youAreDriver).toBe(false)
      expect(story.current.model.sandboxes[0]?.status).toBe("ready")
      story.send(AppMessage.ClickedReconnect())
      expect(story.current.model.terminalAttachment).toBe(attachmentId + 1)
      story.expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("marks an ended session stopped and prevents reconnect", () => {
    Effect.gen(function* () {
      const story = yield* setup
      const attachmentId = story.current.model.terminalAttachment
      story.send(AppMessage.TerminalEvent({ sandboxId: sandbox.id, routeVersion: 0, attachmentId, event: TerminalMountEvent.SessionStopped({ message: "Terminal session ended." }) }))
        .send(AppMessage.ClickedReconnect())
      expect(story.current.model.terminalAttachment).toBe(attachmentId)
      expect(story.current.model.youAreDriver).toBe(false)
      expect(story.current.model.terminalConnecting).toBe(false)
      expect(story.current.model.sandboxes[0]?.status).toBe("stopped")
      story.expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("ignores late frames for another sandbox, retired attachment, and prior route", () => {
    Effect.gen(function* () {
      const story = yield* setup
      const attachmentId = story.current.model.terminalAttachment
      const event = TerminalMountEvent.LeaseUpdated({ lease, youAreDriver: true, canDrive: true })
      story.send(AppMessage.TerminalEvent({ sandboxId: "another-terminal", attachmentId, routeVersion: 0, event }))
        .send(AppMessage.TerminalEvent({ sandboxId: sandbox.id, attachmentId: attachmentId - 1, routeVersion: 0, event }))
      expect(story.current.model.youAreDriver).toBe(false)
      story.send(AppMessage.ChangedRoute({ route: AppRoute.Landing() }))
        .send(AppMessage.TerminalEvent({ sandboxId: sandbox.id, attachmentId, routeVersion: 0, event }))
      expect(story.current.model.youAreDriver).toBe(false)
      expect(story.current.model.connected).toBe(false)
      story.expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("marks historical commit counts unavailable without hiding the sandbox", () => {
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(App, { route: AppRoute.App() })
      const legacy = { ...sandbox, status: "stopping" as const, branch: "legacy", storageReadError: "unavailable" as const, commits: [{ sha: "historical-label", message: "old", author: "will", branch: "legacy", timestamp: 1 }] }
      scene.resolve(LoadSession, AppMessage.SessionLoaded({ info: { authenticated: true, authMode: "dev", quota, user } }))
        .resolve(OpenWorkspaceForRoute, AppMessage.WorkspaceLoaded({ routeVersion: 0, activeSandbox: legacy, sandboxes: [legacy], changesets: [], quota }))
        .expect(HtmlLocator.role("alert")).toHaveText("Storage unavailable")
        .expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it("retains a recovery-required sandbox after verified absence without claiming checkpoint success", () => {
    Effect.gen(function* () {
      const story = yield* setup
      const recovery = { ...sandbox, status: "recovery-required" as const, lease: { driver: null, viewers: [], acquiredAt: null }, stopOperationId: "absence-proof" }
      story.send(AppMessage.ClickedStopSandbox({ sandboxId: sandbox.id }))
        .resolve(StopSandboxCmd, AppMessage.SandboxRecoveryRequired({ sandbox: recovery, quota: { ...quota, activeSandboxes: 0 }, routeVersion: 0 }))
      expect(story.current.model.sandboxes).toEqual([recovery])
      expect(story.current.model.activeSandboxId).toBe(sandbox.id)
      expect(story.current.model.quota?.activeSandboxes).toBe(0)
      expect(story.current.model.youAreDriver).toBe(false)
      expect(story.current.model.connected).toBe(false)
      story.send(AppMessage.ClickedFork()).send(AppMessage.ClickedReconnect()).send(AppMessage.ClickedStopSandbox({ sandboxId: sandbox.id })).expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("shows compute absence and missing checkpoint without a reconnect or stop button", () => {
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(App, { route: AppRoute.App() })
      const recovery = { ...sandbox, status: "recovery-required" as const }
      scene.resolve(LoadSession, AppMessage.SessionLoaded({ info: { authenticated: true, authMode: "dev", quota: { ...quota, activeSandboxes: 0 }, user } }))
        .resolve(OpenWorkspaceForRoute, AppMessage.WorkspaceLoaded({ routeVersion: 0, activeSandbox: recovery, sandboxes: [recovery], changesets: [], quota: { ...quota, activeSandboxes: 0 } }))
        .expect(HtmlLocator.role("status")).toHaveText("Recovery required. Compute is off; draft checkpoint unavailable.")
        .expect(HtmlLocator.role("button", { name: "Reconnect" })).toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "Stop sandbox" })).toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "Fork" })).toBeDisabled(true)
        .expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })

})
