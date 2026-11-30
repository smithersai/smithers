// Use Alchemy's production Worker bundler and entrypoint generator. Export kinds
// select the bridges; all fetch, storage and container implementations come from ShApi.
import { WorkerBundle } from "@alchemy.run/cloudflare/Workers/Sources/Rolldown"
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import { Effect, Layer } from "effect"
import { resolve } from "node:path"
import vibelang from "vibelang-unplugin/rolldown"

const out = process.argv[2]
await Effect.runPromise(
  Effect.gen(function* () {
    const bundler = yield* WorkerBundle
    return yield* bundler.build({
      id: "ShApi",
      main: resolve("worker/ShApi.ts"),
      compatibility: { date: "2026-10-01", flags: ["nodejs_compat", "enable_request_signal"] },
      stack: { name: "smithers-sh", stage: "test" },
      entry: {
        kind: "effect",
        exports: { ShHubObject: { kind: "durableObject" }, ShBoxObject: { kind: "durableObject" } },
      },
      extraOptions: { input: { plugins: [vibelang()] }, output: { dir: out, sourcemap: false } },
    })
  }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
)
