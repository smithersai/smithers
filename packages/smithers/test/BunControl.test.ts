/** The public Bun composition loads under Bun and discovers without importing flow modules. */
import { Effect, Layer } from "effect"
import { execFile } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { expect, it, vi } from "vitest"
import * as BunControl from "../src/BunControl.ts"

it("defers Bun adapters until building either public layer and forwards each root", async () => {
  const built: Array<string> = []
  const implementation = {
    loaded: vi.fn(),
    layerControl: vi.fn(() =>
      Layer.effectDiscard(Effect.sync(() => {
        built.push("control")
      }))
    ),
    layerRegistry: vi.fn(() =>
      Layer.effectDiscard(Effect.sync(() => {
        built.push("registry")
      }))
    )
  }
  let cached: Promise<{ readonly native: typeof implementation }> | undefined
  const deferred = BunControl.makeBunControl(() =>
    cached ??= Promise.resolve().then(() => {
      implementation.loaded()
      return { native: implementation }
    }) as any
  )
  const controlConfig = { root: "/virtual/control" }
  const control = deferred.layerControl(controlConfig)
  const registry = deferred.layerRegistry("/virtual/registry")
  expect(implementation.loaded).not.toHaveBeenCalled()
  expect(implementation.layerControl).not.toHaveBeenCalled()
  expect(implementation.layerRegistry).not.toHaveBeenCalled()
  expect(built).toEqual([])

  await Effect.runPromise(Effect.provide(Effect.void, control))
  expect(implementation.layerControl).toHaveBeenCalledExactlyOnceWith(controlConfig)
  expect(implementation.layerRegistry).not.toHaveBeenCalled()
  expect(built).toEqual(["control"])

  await Effect.runPromise(Effect.provide(Effect.void, registry))
  expect(implementation.layerRegistry).toHaveBeenCalledExactlyOnceWith("/virtual/registry")
  expect(implementation.loaded).toHaveBeenCalledTimes(1)
  expect(built).toEqual(["control", "registry"])
})

const execute = promisify(execFile)
const module = new URL("../src/BunControl.ts", import.meta.url).href

it("lists no flows under Bun for a root without flows/", async () => {
  const root = await mkdtemp(join(tmpdir(), "bun-control-"))
  try {
    const script = `
      import * as BunControl from ${JSON.stringify(module)}
      import * as Registry from "@smthrs/registry/Registry"
      import { Effect } from "effect"
      const listed = await Effect.runPromise(Registry.Registry.pipe(
        Effect.flatMap((registry) => registry.list()),
        Effect.provide(BunControl.layerRegistry(${JSON.stringify(root)}))
      ))
      console.log(JSON.stringify({ listed: listed.length }))
    `
    const { stdout } = await execute("bun", ["--eval", script], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: join(root, "missing-helper") },
      timeout: 120_000
    })
    expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual({ listed: 0 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 125_000)

it("discovers a real Bun flow descriptor without the guarded filesystem helper", async () => {
  const root = await mkdtemp(join(tmpdir(), "bun-control-flow-"))
  try {
    await mkdir(join(root, ".smithers", "flows", "review"), { recursive: true })
    await writeFile(
      join(root, ".smithers", "flows", "review", "SKILL.md"),
      [
        "---",
        "description: Reviews the change.",
        "---",
        "",
        "# Review",
        "",
        "Inspect the change."
      ].join("\n")
    )
    const script = `
      import * as BunControl from ${JSON.stringify(module)}
      import * as Registry from "@smthrs/registry/Registry"
      import { Effect } from "effect"
      const listed = await Effect.runPromise(Registry.Registry.pipe(
        Effect.flatMap((registry) => registry.list()),
        Effect.provide(BunControl.layerRegistry(${JSON.stringify(root)}))
      ))
      console.log(JSON.stringify(listed.map(({ name, description, body, path }) => ({ name, description, bodyTag: body._tag, path }))))
    `
    const { stdout } = await execute("bun", ["--eval", script], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: join(root, "missing-helper") },
      timeout: 120_000
    })
    expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual([{
      name: "review",
      description: "Reviews the change.",
      bodyTag: "Markdown",
      path: join(root, ".smithers", "flows", "review", "SKILL.md")
    }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 125_000)

// Source always runs; the ESM package build runs with its sibling vendor adapters
// only when its public wrapper and internal implementation are each present and
// at least as new as the source they were built from, and is reported as skipped otherwise.
const builtFile = (path: string) => new URL(`../dist/esm/${path}.js`, import.meta.url)
const sourceFile = (path: string) => new URL(`../src/${path}.ts`, import.meta.url)
const builtIsCurrent = ["BunControl", "internal/BunControl"].every((path) =>
  existsSync(builtFile(path)) && statSync(builtFile(path)).mtimeMs >= statSync(sourceFile(path)).mtimeMs
)
const closesControlLayer = async (href: string) => {
  const root = await mkdtemp(join(tmpdir(), "bun-control-layer-"))
  try {
    const script = `
      import * as BunControl from ${JSON.stringify(href)}
      import { Effect } from "effect"
      process.chdir(${JSON.stringify(root)})
      await Effect.runPromise(Effect.void.pipe(
        Effect.provide(BunControl.layerControl({ root: ${JSON.stringify(root)} }))
      ))
      console.log(JSON.stringify({ closed: true }))
    `
    const { stdout } = await execute("bun", ["--eval", script], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, SMITHERS_WORKSPACE_JJ_EXPORT_BINARY: join(root, "missing-helper") },
      timeout: 120_000
    })
    expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual({ closed: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

it("builds and closes the source Bun control layer for an empty root", () => closesControlLayer(module), 125_000)

it.skipIf(!builtIsCurrent)(
  "builds and closes the built Bun control layer for an empty root (skipped unless dist/esm BunControl and internal/BunControl exist and are no older than src)",
  () => closesControlLayer(builtFile("BunControl").href),
  125_000
)
