import { Router } from "@effect/ui"
import { BrowserHost, BrowserRouter } from "@effect/ui/html"
import { Effect, Layer } from "effect"
import { HubClientLive } from "../client/HubClient.ts"
import { App, AppCommandsLayer } from "./App.ts"
import { tryLoadGhosttySurfaceFactory } from "./GhosttySurface.ts"
import { AppRoute } from "./routes.ts"
import { registerTerminalSurfaceFactory } from "./TerminalMount.ts"
import "./styles.css"

const root = document.getElementById("root")
if (!root) throw new Error("Missing #root mount element")

void tryLoadGhosttySurfaceFactory().then((factory) => {
  if (factory) registerTerminalSurfaceFactory(factory)
})

const Main = BrowserHost.mount(App, Router.props(AppRoute), root).pipe(
  Layer.provide(AppCommandsLayer),
  Layer.provide(BrowserRouter.layer({ routes: AppRoute })),
  Layer.provide(HubClientLive()),
)

Layer.launch(Main).pipe(Effect.runFork)
