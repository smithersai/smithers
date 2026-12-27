import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, expect, it } from "vitest"
import * as Checks from "../src/Checks.ts"
import type { UnitPlan } from "../src/Units.ts"

const unit: UnitPlan = {
  id: "workflow:a",
  kind: "workflow",
  sources: ["a.jsx"],
  targets: ["flows/a/flow.ts"],
  constructs: [],
  mapping: [],
  hints: { zod: [], prompt: [] },
  unsafe: [],
  notes: [],
  specifiers: {},
  verification: {
    install: undefined,
    format: undefined,
    typecheck: [],
    test: undefined,
    discovery: { flowsDir: "flows" },
    notes: []
  }
}

/** The findings of one named check over one changed file. */
const findings = async (
  name: string,
  file: string,
  text: string,
  reported: ReadonlyArray<Checks.ReportedEntry> = [],
  decisions: ReadonlyArray<string> = []
) => {
  const root = await mkdtemp(join(tmpdir(), "migrate-checks-"))
  try {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), text)
    const results = await Effect.runPromise(
      Checks.run(root, unit, [file], { sources: new Map(), digests: new Map() }, reported, decisions).pipe(
        Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))
      )
    )
    const result = results.find((entry) => entry.name === name)
    if (result === undefined) throw new Error(`no check is named "${name}"`)
    return result.findings
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe("every TODO marker is reported", () => {
  const check = "every TODO marker is reported"
  const todo = `${Checks.marker}: Saga`

  it.each([
    ["line", "src/a.ts", `// ${todo}\n`],
    ["block", "src/a.ts", `/* ${todo} */\n`],
    ["JSX", "src/a.tsx", `export const view = <div>{/* ${todo} */}</div>\n`],
    ["HTML", "docs/a.md", `<!-- ${todo} -->\n`]
  ])("accepts a reported marker in a %s comment", async (_kind, file, text) => {
    expect(await findings(check, file, text, [{ file, construct: "Saga" }])).toEqual([])
  })

  it("still refuses an unreported marker after a reported one on the same line", async () => {
    const file = "src/a.ts"
    const text = `/* ${todo} */ /* ${Checks.marker}: Loop */\n`
    const found = await findings(check, file, text, [{ file, construct: "Saga" }])
    expect(found.map((finding) => finding.message)).toEqual([
      `${Checks.marker} for "Loop" has no unresolved or unsupported report entry`
    ])
  })
})

describe("every seat comes from the source or from a decision", () => {
  const check = "every seat comes from the source or from a decision"
  const seat = (decision: string) =>
    findings(check, "flows/a/seat.ts", `export const options = { seat: "anthropic:model-1" }\n`, [], [decision])

  it.each([
    "anthropic:model-10",
    "anthropic:model-1-mini",
    "anthropic:model-1.5",
    "proxy/anthropic:model-1",
    "other:anthropic:model-1"
  ])(
    "refuses a decision for %s",
    async (decision) => {
      expect(await seat(decision)).toHaveLength(1)
    }
  )

  it.each(["anthropic:model-1", "Use anthropic:model-1.", "Use `anthropic:model-1`, not model-10"])(
    "accepts the decision %s",
    async (decision) => {
      expect(await seat(decision)).toEqual([])
    }
  )
})

describe("no scheduler loop under the flows directory", () => {
  const check = "no scheduler loop under the flows directory"

  it.each(["for (;;) {}", "for (; true;) {}", "for (; (1);) {}", "do {} while (true)", "while (1) {}"])(
    "refuses %s",
    async (loop) => {
      expect(await findings(check, "flows/a/loop.ts", `export const run = () => { ${loop} }\n`)).toHaveLength(1)
    }
  )

  it.each(["for (let i = 0; i < 3; i++) {}", "do {} while (false)"])("accepts a bounded loop %s", async (loop) => {
    const text = `export const run = () => { ${loop} }\n`
    expect(await findings(check, "flows/a/loop.ts", text)).toEqual([])
  })
})
