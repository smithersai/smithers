import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import type * as Detect from "../src/Detect.ts"
import * as Ts from "../src/internal/Ts.ts"
import * as Inventory from "../src/Inventory.ts"

/** The `Task` hits of `workflow.tsx`, scanned with the modules beside it. */
const tasks = async (sources: Readonly<Record<string, string>>) => {
  const detection: Detect.Detection = {
    root: ".",
    files: Object.keys(sources),
    manifests: [],
    lockfiles: [],
    packageManager: undefined,
    tsconfigs: [],
    pragmas: [],
    imports: [],
    workflowFiles: [{ path: "workflow.tsx", kind: "tsx", api: "smthrs", headers: new Map(), localImports: [] }],
    prompts: [],
    scripts: [],
    config: {
      smithersConfig: undefined,
      agents: [],
      preload: [],
      bunfig: [],
      gateway: [],
      toon: [],
      listeners: [],
      packs: [],
      assetTypes: [],
      gitignore: [],
      skills: [],
      evals: []
    },
    integrations: [],
    effectPin: undefined,
    effectDeclarations: [],
    globalState: [],
    warnings: [],
    components: [],
    libs: [],
    tests: [],
    uis: [],
    sources: new Map(Object.entries(sources))
  }
  const hits = await Effect.runPromise(
    Effect.flatMap(Ts.session, (parse) => Inventory.scan(detection, parse)).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.scoped
    )
  )
  return hits.filter((hit) => hit.construct === "Task")
}

const importing = (specifier: string): string => `import { Task } from "${specifier}"\nexport default <Task id="a" />\n`

const declaring = `import { createSmithers } from "smthrs"\nexport const { Task } = createSmithers({})\n`

describe("factory re-exports", () => {
  it.each<[string, Readonly<Record<string, string>>]>([
    ["a local export list", {
      "workflow.tsx": importing("./runtime"),
      "runtime.ts": `import { createSmithers } from "smthrs"\nconst { Task } = createSmithers({})\nexport { Task }\n`
    }],
    ["a directory index", { "workflow.tsx": importing("./lib"), "lib/index.ts": declaring }],
    ["a renamed local declared after the export list", {
      "workflow.tsx": importing("./runtime.js"),
      "runtime.ts": `export { T as Task }\nimport * as Old from "smthrs"\nconst { Task: T } = Old.createSmithers({})`
    }],
    ["a named import and export through cyclic barrels", {
      "workflow.tsx": importing("./barrel"),
      "barrel.ts": `export * from "./loop"`,
      "loop.ts": `import { Task as T } from "./runtime"\nexport { T as Task }\nexport * from "./barrel"`,
      "runtime.ts": declaring
    }],
    ["a local wrapper of a factory", {
      "workflow.tsx": importing("./runtime"),
      "runtime.ts": `import { kit } from "./kit"\nexport const { Task } = kit({})`,
      "kit.ts": `export function kit(s) { return createSmithers(s) }`
    }],
    ["a wrapper of a renamed factory", {
      "workflow.tsx": importing("./runtime"),
      "runtime.ts": `import { kit } from "./kit"\nexport const { Task } = kit({})`,
      "kit.ts": `import { createSmithers as create } from "smthrs"\nexport const kit = (s) => create(s)`
    }],
    ["a star re-export of a directory index", {
      "workflow.tsx": importing("./barrel"),
      "barrel.ts": `export * from "./lib"\n`,
      "lib/index.ts": declaring
    }],
    ["a renamed factory import", {
      "workflow.tsx": importing("./runtime"),
      "runtime.ts": `import { createSmithers as create } from "smthrs"\nexport const { Task } = create({})\n`
    }],
    ["a renamed factory import in one file", {
      "workflow.tsx":
        `import { createSmithers as create } from "smthrs"\nconst { Task } = create({})\nexport default <Task id="a" />\n`
    }]
  ])("resolves %s", async (_name, sources) => {
    expect(await tasks(sources)).toHaveLength(1)
  })

  it.each([1, 2, 4, 8])("distinguishes type and value exports in %i cyclic barrels", async (size) => {
    const sources: Record<string, string> = {
      "workflow.tsx": importing("./b0"),
      "runtime.ts": `import { createSmithers as make } from "smthrs"\nexport const { Task } = make({})`
    }
    for (let i = 0; i < size; i++) sources[`b${i}.ts`] = `export * from "./b${(i + 1) % size}"`
    const leaf = `b${size - 1}.ts`
    const cycle = sources[leaf]!
    sources[leaf] = cycle + "\nexport type { Task } from \"./runtime\""
    expect(await tasks(sources)).toEqual([])

    sources[leaf] = cycle + "\nexport { Task } from \"./runtime\""
    const hits = await tasks(sources)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ file: "workflow.tsx", line: 2, props: ["id"] })
  })

  it("prefers a file over the directory of the same name", async () => {
    expect(
      await tasks({
        "workflow.tsx": importing("./lib"),
        "lib.ts": "export const Task = () => null\n",
        "lib/index.ts": declaring
      })
    ).toEqual([])
  })

  it.each([
    `export type { Task } from "./lib"`,
    `export { type Task } from "./lib"`,
    `export * as kit from "./lib"`,
    `export * from "./lib.js"`,
    `import type { Task } from "./lib"\nexport { Task }`
  ])("does not invent a binding for %s", async (text) => {
    expect(await tasks({ "workflow.tsx": importing("./barrel"), "barrel.ts": text, "lib/index.ts": declaring }))
      .toEqual([])
  })

  it("does not bind a re-export in the exporting file", async () => {
    expect(
      await tasks({
        "workflow.tsx": `export { Task } from "./lib"\nexport default <Task id="a" />`,
        "lib.ts": declaring
      })
    ).toEqual([])
  })

  it("ignores a foreign factory in one file and through a re-export", async () => {
    const foreign = `import { createSmithers } from "@smithers-ai/workflow"\n`
    expect(
      await tasks({
        "workflow.tsx": `${foreign}const { Task } = createSmithers({})\nexport default <Task id="a" />\n`
      })
    ).toEqual([])
    expect(
      await tasks({
        "workflow.tsx": importing("./runtime"),
        "runtime.ts": `${foreign}export const { Task } = createSmithers({})\n`
      })
    ).toEqual([])
  })

  it("ignores a wrapper around a foreign factory", async () => {
    expect(
      await tasks({
        "workflow.tsx": importing("./runtime"),
        "runtime.ts": `import { kit } from "./kit"\nexport const { Task } = kit({})`,
        "kit.ts":
          `import { createSmithers } from "@smithers-ai/workflow"\nexport function kit(s) {return createSmithers(s)}`
      })
    ).toEqual([])
  })
})

describe("payload fields", () => {
  const payloadFields = (input: string): string | undefined => {
    const text = [
      `import { createSmithers } from "smthrs"`,
      `import Prompt from "./prompt.mdx"`,
      `const { Task } = createSmithers({ input: ${input} })`,
      `export default <Task id="a"><Prompt topic={ctx.input.topic} /></Task>`
    ].join("\n")
    const hits = Inventory.scanFile("workflow.tsx", text, { factories: Inventory.factoryNames(new Map()) })
    return hits.find((hit) => hit.construct === "Task")?.detail?.["payloadFields"]
  }

  it.each<[string, string, string | undefined]>([
    ["the top-level field", "z.object({ meta: z.object({ topic: z.number() }), topic: z.string() })", "z.string()"],
    ["an extended field", "z.object({ topic: z.number() }).extend({ topic: z.string() })", "z.string()"],
    ["a merged field", "z.object({ a: z.number() }).merge(z.object({ topic: z.string() }))", "z.string()"],
    ["a merge override", "z.object({ topic: z.number() }).merge(z.object({ topic: z.string() }))", "z.string()"],
    ["a retained field", "(z.object({ topic: z.string() }).strict()).extend({ other: z.number() })", "z.string()"],
    ["a quoted field", "z.strictObject({ \"topic\": z.string() })", "z.string()"],
    ["nothing for an array element", "z.object({ topic: z.number() }).array()", undefined],
    ["nothing after a dynamic override", "z.object({ topic: z.number() }).extend(fields)", undefined],
    ["nothing after a spread", "z.object({ topic: z.number(), ...fields })", undefined],
    ["nothing for a nested field", "z.object({ meta: z.object({ topic: z.number() }) })", undefined]
  ])("reads %s", (_name, input, chain) => {
    expect(payloadFields(input)).toBe(chain === undefined ? undefined : JSON.stringify({ topic: chain }))
  })

  it("applies top-level overrides in order despite nested fields with the same name", () => {
    let seed = 0xe3da9c78
    for (let trial = 0; trial < 48; trial++) {
      let schema = "z.object({ topic: z.string() })"
      let expected = "z.string()"
      for (let step = 0; step < 4; step++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        const value = (seed >>> 8) % 2 === 0 ? "z.boolean()" : "z.number()"
        const nested = (seed >>> 12) % 2 === 0
        const shape = nested ? `{ meta: z.object({ topic: ${value} }) }` : `{ topic: ${value} }`
        schema += (seed >>> 16) % 2 === 0 ? `.extend(${shape})` : `.merge(z.object(${shape}))`
        if (!nested) expected = value
      }
      expect(payloadFields(schema), schema).toBe(JSON.stringify({ topic: expected }))
    }
  })
})
