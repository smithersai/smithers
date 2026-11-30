import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing"
import { Story } from "@effect/ui/testing"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  App, AppMessage, CheckRepositoryAdmission, CheckRepositorySource, LoadSession, OpenWorkspaceForRoute, RequestRepository,
} from "../src/ui/App.ts"
import { AppRoute } from "../src/ui/routes.ts"

const route = AppRoute.Repo({ params: { org: "unknown", repo: "unadded" } })

describe("repository admission UI state", () => {
  it("keeps public admission and requests available when session resolution fails", () => {
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(App, { route })
      scene.expectExact(LoadSession.make(), CheckRepositoryAdmission.make({ ...route.params, routeVersion: 0 }))
        .resolve(LoadSession, AppMessage.RequestFailed({ message: "Session unavailable" }))
        .resolve(CheckRepositoryAdmission, AppMessage.AdmissionLoaded({ routeVersion: 0, approved: false }))
        .expect(HtmlLocator.role("button", { name: "Request to add repo" })).toHaveText("Request to add repo")
        .click(HtmlLocator.role("button", { name: "Request to add repo" }))
        .expectExact(RequestRepository.make({ ...route.params, routeVersion: 0 }))
        .resolve(RequestRepository, AppMessage.RepositoryRequestFailed({ routeVersion: 0 }))
        .expect(HtmlLocator.role("alert")).toHaveText("Request failed. Try again.")
        .expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it("keeps the session failure and retry visible when public admission succeeds later", () => {
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(App, { route })
      scene.expectExact(LoadSession.make(), CheckRepositoryAdmission.make({ ...route.params, routeVersion: 0 }))
        .resolve(LoadSession, AppMessage.RequestFailed({ message: "Session unavailable" }))
        .resolve(CheckRepositoryAdmission, AppMessage.AdmissionLoaded({ routeVersion: 0, approved: true }))
        .expect(HtmlLocator.role("link", { name: "Retry" })).toHaveText("Retry")
        .expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it("ignores prior-route admission and receipt results without opening a workspace", () => {
    Effect.gen(function* () {
      const scene = yield* Story.make(App, { route })
      scene.expectExact(LoadSession.make(), CheckRepositoryAdmission.make({ ...route.params, routeVersion: 0 }))
        .resolve(LoadSession, AppMessage.RequestFailed({ message: "Session unavailable" }))
        .keepPending(CheckRepositoryAdmission)
        .send(AppMessage.ChangedRoute({ route: AppRoute.Repo({ params: { org: "another", repo: "repo" } }) }))
        .expectExact(
          CheckRepositoryAdmission.make({ ...route.params, routeVersion: 0 }),
          CheckRepositoryAdmission.make({ org: "another", repo: "repo", routeVersion: 1 }),
        )
        .resolve(CheckRepositoryAdmission.make({ ...route.params, routeVersion: 0 }),
          AppMessage.AdmissionLoaded({ routeVersion: 0, approved: true }))
        .keepPending(CheckRepositoryAdmission)
        .send(AppMessage.RepositoryRequested({ routeVersion: 0, position: 10 }))
        .resolve(CheckRepositoryAdmission, AppMessage.AdmissionLoaded({ routeVersion: 1, approved: false }))
        .expectNone()
      expect(scene.current.model.requestStatus).toBe("idle")
      expect(scene.current.model.sandboxes).toEqual([])
    }).pipe(Effect.scoped, Effect.runSync)
  })

  it("shows a failed approved open with scoped retry instead of a starting terminal", () => {
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(App, { route })
      scene.expectExact(LoadSession.make(), CheckRepositoryAdmission.make({ ...route.params, routeVersion: 0 }))
        .resolve(LoadSession, AppMessage.SessionLoaded({ info: {
          authenticated: true, authMode: "dev", quota: null,
          user: { id: "dev:will", login: "will", role: "maintainer", avatarUrl: "" },
        } }))
        .resolve(CheckRepositoryAdmission, AppMessage.AdmissionLoaded({ routeVersion: 0, approved: true }))
        .expectExact(CheckRepositorySource.make({ ...route.params, routeVersion: 0 }))
        .resolve(CheckRepositorySource, AppMessage.SourceLoaded({ routeVersion: 0, status: { state: "existing", canAdd: false, canResume: false } }))
        .expectExact(OpenWorkspaceForRoute.make({ route, routeVersion: 0 }))
        .resolve(OpenWorkspaceForRoute, AppMessage.ScopedRequestFailed({ routeVersion: 0, message: "Repository not added." }))
        .expect(HtmlLocator.role("alert")).toHaveText("Repository not added.")
        .click(HtmlLocator.role("button", { name: "Retry" }))
        .expectExact(OpenWorkspaceForRoute.make({ route, routeVersion: 0 }))
        .resolve(OpenWorkspaceForRoute, AppMessage.ScopedRequestFailed({ routeVersion: 0, message: "Repository not added." }))
        .expect(HtmlLocator.role("alert")).toHaveText("Repository not added.")
        .expectNone()
    }).pipe(Effect.scoped, Effect.runSync)
  })

})
