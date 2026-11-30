import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Story } from "@effect/ui/testing"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  App,
  AppMessage,
  AddRepositorySource,
  CheckRepositoryAdmission,
  CheckRepositorySource,
  LaunchRepositorySource,
  LoadSession,
  OpenWorkspaceForRoute,
} from "../src/ui/App.ts"
import { AppRoute } from "../src/ui/routes.ts"

const route = AppRoute.Repo({ params: { org: "approved", repo: "source" } })
const session = {
  authenticated: true,
  authMode: "dev" as const,
  quota: null,
  user: { id: "dev:will", login: "will", role: "maintainer" as const, avatarUrl: "" },
}
const makeScene = Effect.gen(function* () {
  const scene = yield* HtmlScene.make(App, { route })
  scene
    .resolve(LoadSession, AppMessage.SessionLoaded({ info: session }))
    .resolve(CheckRepositoryAdmission, AppMessage.AdmissionLoaded({ routeVersion: 0, approved: true }))
    .expectExact(CheckRepositorySource.make({ ...route.params, routeVersion: 0 }))
  return scene
})

describe("explicit repository source consent", () => {
  it("gates approved unadded workspaces and double clicks until request and real completion", () => {
    Effect.gen(function* () {
      const scene = yield* makeScene
      scene
        .resolve(
          CheckRepositorySource,
          AppMessage.SourceLoaded({
            routeVersion: 0,
            status: { state: "unadded", canAdd: true, canResume: false },
          }),
        )
        .expectNone()
        .click(HtmlLocator.role("button", { name: "Add repo" }))
        .expect(HtmlLocator.role("button", { name: "Add repo" }))
        .toBeDisabled()
        .expectExact(AddRepositorySource.make({ ...route.params, routeVersion: 0 }))
        .resolve(
          AddRepositorySource,
          AppMessage.SourceRequested({
            routeVersion: 0,
            status: { state: "requested", canAdd: false, canResume: true, requestId: "source-1" },
          }),
        )
        .expectExact(LaunchRepositorySource.make({ ...route.params, routeVersion: 0, requestId: "source-1" }))
        .expect(HtmlLocator.role("status"))
        .toHaveText("Requested · source-1")
      scene.expect(HtmlLocator.role("button", { name: "Fork" })).toBeAbsent()
      scene
        .resolve(
          LaunchRepositorySource,
          AppMessage.SourceLaunched({
            routeVersion: 0,
            status: {
              state: "ready",
              canAdd: false,
              canResume: false,
              sourceCommitOid: "a".repeat(40),
              requestId: "source-1",
            },
          }),
        )
        .expectExact(OpenWorkspaceForRoute.make({ route, routeVersion: 0 }))
        .resolve(
          OpenWorkspaceForRoute,
          AppMessage.ScopedRequestFailed({ routeVersion: 0, message: "fixture open failed" }),
        )
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("never launches a pending request on visit and retries the same durable key after failure", () => {
    Effect.gen(function* () {
      const scene = yield* makeScene
      scene
        .resolve(
          CheckRepositorySource,
          AppMessage.SourceLoaded({
            routeVersion: 0,
            status: { state: "requested", canAdd: false, canResume: true, requestId: "persisted" },
          }),
        )
        .expectNone()
        .click(HtmlLocator.role("button", { name: "Retry import" }))
        .expectExact(LaunchRepositorySource.make({ ...route.params, routeVersion: 0, requestId: "persisted" }))
        .resolve(
          LaunchRepositorySource,
          AppMessage.SourceLaunchFailed({ routeVersion: 0, message: "Source unavailable" }),
        )
        .expectExact(CheckRepositorySource.make({ ...route.params, routeVersion: 0 }))
        .resolve(
          CheckRepositorySource,
          AppMessage.SourceLoaded({
            routeVersion: 0,
            status: {
              state: "failed",
              canAdd: false,
              canResume: true,
              requestId: "persisted",
              error: "Source unavailable",
              retryable: true,
            },
          }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Source unavailable")
        .click(HtmlLocator.role("button", { name: "Retry import" }))
        .expectExact(LaunchRepositorySource.make({ ...route.params, routeVersion: 0, requestId: "persisted" }))
        .resolve(
          LaunchRepositorySource,
          AppMessage.SourceLaunchFailed({ routeVersion: 0, message: "still unavailable" }),
        )
        .expectExact(CheckRepositorySource.make({ ...route.params, routeVersion: 0 }))
        .resolve(
          CheckRepositorySource,
          AppMessage.SourceFailed({ routeVersion: 0, message: "Status unavailable." }),
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("Status unavailable.")
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("shows awaiting setup to nonoperators and preserves existing workspaces", () => {
    Effect.gen(function* () {
      const scene = yield* makeScene
      scene
        .resolve(
          CheckRepositorySource,
          AppMessage.SourceLoaded({
            routeVersion: 0,
            status: { state: "unadded", canAdd: false, canResume: false },
          }),
        )
        .expect(HtmlLocator.role("status"))
        .toHaveText("Awaiting setup")
        .expect(HtmlLocator.role("button", { name: "Add repo" }))
        .toBeAbsent()
        .expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("opens an existing workspace during a failed import and leaves retry deliberate", () => {
    Effect.gen(function* () {
      const scene = yield* makeScene
      scene
        .resolve(
          CheckRepositorySource,
          AppMessage.SourceLoaded({
            routeVersion: 0,
            status: {
              state: "failed",
              workspaceAvailable: true,
              canAdd: false,
              canResume: true,
              requestId: "prior-workspace",
              error: "Source unavailable",
              retryable: true,
            },
          }),
        )
        .expectExact(OpenWorkspaceForRoute.make({ route, routeVersion: 0 }))
        .resolve(
          OpenWorkspaceForRoute,
          AppMessage.ScopedRequestFailed({ routeVersion: 0, message: "workspace read failed" }),
        )
        .expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("keeps ordinary terminal startup independent of repository source admission", () => {
    Effect.gen(function* () {
      const route = AppRoute.App()
      const scene = yield* Story.make(App, { route })
      scene
        .expectExact(LoadSession.make())
        .resolve(LoadSession, AppMessage.SessionLoaded({ info: session }))
        .expectExact(OpenWorkspaceForRoute.make({ route, routeVersion: 0 }))
        .resolve(
          OpenWorkspaceForRoute,
          AppMessage.ScopedRequestFailed({ routeVersion: 0, message: "fixture read failed" }),
        )
        .expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("ignores a persisted add response after navigation, without launching or opening", () => {
    Effect.gen(function* () {
      const scene = yield* Story.make(App, { route })
      scene
        .resolve(LoadSession, AppMessage.SessionLoaded({ info: session }))
        .resolve(CheckRepositoryAdmission, AppMessage.AdmissionLoaded({ routeVersion: 0, approved: true }))
        .resolve(
          CheckRepositorySource,
          AppMessage.SourceLoaded({
            routeVersion: 0,
            status: { state: "unadded", canAdd: true, canResume: false },
          }),
        )
        .send(AppMessage.ClickedAddSource())
        .keepPending(AddRepositorySource)
        .send(AppMessage.ChangedRoute({ route: AppRoute.Repo({ params: { org: "other", repo: "repo" } }) }))
        .resolve(
          AddRepositorySource,
          AppMessage.SourceRequested({
            routeVersion: 0,
            status: { state: "requested", canAdd: false, canResume: true, requestId: "old-route" },
          }),
        )
        .expectExact(CheckRepositoryAdmission.make({ org: "other", repo: "repo", routeVersion: 1 }))
        .resolve(CheckRepositoryAdmission, AppMessage.AdmissionLoaded({ routeVersion: 1, approved: false }))
      expect(scene.current.model.source).toBeNull()
    }).pipe(Effect.scoped, Effect.runSync)
  })
  it("ignores source results after switching account", () => {
    Effect.gen(function* () {
      const scene = yield* Story.make(App, { route })
      scene
        .resolve(LoadSession, AppMessage.SessionLoaded({ info: session }))
        .resolve(CheckRepositoryAdmission, AppMessage.AdmissionLoaded({ routeVersion: 0, approved: true }))
        .keepPending(CheckRepositorySource)
        .send(
          AppMessage.SessionLoaded({
            info: { ...session, user: { ...session.user, id: "dev:guest", login: "guest", role: "user" } },
          }),
        )
        .resolve(
          CheckRepositorySource.make({ ...route.params, routeVersion: 0 }),
          AppMessage.SourceLoaded({
            routeVersion: 0,
            status: { state: "ready", canAdd: false, canResume: false },
          }),
        )
        .expectExact(CheckRepositoryAdmission.make({ ...route.params, routeVersion: 1 }))
        .resolve(CheckRepositoryAdmission, AppMessage.AdmissionLoaded({ routeVersion: 1, approved: false }))
        .expectNone()
      expect(scene.current.model.admission).toBe("unapproved")
      scene.send(AppMessage.SessionLoaded({ info: session }))
        .expectExact(CheckRepositoryAdmission.make({ ...route.params, routeVersion: 2 }))
        .resolve(CheckRepositoryAdmission, AppMessage.AdmissionLoaded({ routeVersion: 2, approved: true }))
        .expectExact(CheckRepositorySource.make({ ...route.params, routeVersion: 2 }))
        .resolve(CheckRepositorySource, AppMessage.SourceLoaded({
          routeVersion: 2, status: { state: "unadded", canAdd: true, canResume: false },
        }))
      expect(scene.current.model.source?.canAdd).toBe(true)
      expect(scene.current.model.activeSandboxId).toBeNull()
    }).pipe(Effect.scoped, Effect.runSync)
  })
})
