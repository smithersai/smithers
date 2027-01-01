/**
 * P12: a reproducible 120-commit technology shift in five phases, over five
 * seeds with randomized module ids, six planted cross-boundary faults and a
 * real native bridge, plus the inverted shift. Both directions run through the
 * same allowlisted plugins; nothing here or in them names a pair of languages.
 */

import * as Fs from "node:fs"
import * as Path from "node:path"
import { describe, expect, it } from "vitest"
import { affected, type LanguageUnit, planUnits, type Tree } from "../../src/adapters/Languages.ts"
import type { Inventory } from "../../src/execution/PluginFlow.ts"

const FAULTS = [12, 28, 47, 58, 74, 94] as const

const random = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Step {
  readonly index: number
  readonly tree: Tree
  readonly commands: Inventory["commands"]
  /** The file a planted fault lands in, when this commit holds one. */
  readonly fault: string | null
}

/** The language each side of the shift is written in: `from` is retired, `to` takes over. */
interface Sides {
  readonly from: "go" | "rust"
  readonly to: "go" | "rust"
}

const goModule = (dir: string, name: string): Readonly<Record<string, string>> => ({
  [`${dir}/go.mod`]: `module example.com/${name}\n\ngo 1.23\n`
})
const cargoCrate = (dir: string, name: string, native: boolean): Readonly<Record<string, string>> => ({
  [`${dir}/Cargo.toml`]: `[package]\nname = "${name}"\nversion = "0.1.0"\n\n[lib]\n` +
    (native ? `crate-type = ["cdylib"]\n` : `crate-type = ["rlib"]\n`)
})

/** The native bridge: `to` produces it, `from` links it (or the reverse, inverted). */
const bridge = (producer: "go" | "rust", consumer: "go" | "rust"): Readonly<Record<string, string>> => ({
  ...(producer === "rust"
    ? {
      ...cargoCrate("rust/bridge", "bridge", true),
      "rust/bridge/src/lib.rs": "#[no_mangle]\npub extern \"C\" fn answer() -> i32 { 42 }\n"
    }
    : {
      ...goModule("go/bridge", "bridge"),
      "go/bridge/main.go":
        "package main\n\nimport \"C\"\n\n//export Answer\nfunc Answer() C.int { return 42 }\n\nfunc main() {}\n"
    }),
  ...(consumer === "go"
    ? {
      ...goModule("go/ffi", "ffi"),
      "go/ffi/ffi.go":
        "package ffi\n\n// #cgo LDFLAGS: -L../../rust/bridge/target -lbridge\nimport \"C\"\n\nfunc Answer() int { return int(C.answer()) }\n"
    }
    : {
      ...cargoCrate("rust/ffi", "ffi", false),
      "rust/ffi/build.rs": "fn main() { println!(\"cargo:rustc-link-lib=dylib=bridge\"); }\n",
      "rust/ffi/src/lib.rs": "extern \"C\" { fn Answer() -> i32; }\n"
    })
})

const moduleOf = (side: "go" | "rust", id: string): Readonly<Record<string, string>> =>
  side === "go"
    ? { ...goModule(`go/${id}`, id), [`go/${id}/${id}.go`]: `package ${id}\n` }
    : { ...cargoCrate(`rust/${id}`, id, false), [`rust/${id}/src/lib.rs`]: `pub fn ${id}() {}\n` }

/** The workspace manifest the language's one CI command runs from. */
const workspaceOf = (side: "go" | "rust"): Readonly<Record<string, string>> =>
  side === "go" ? { "go/go.work": "go 1.23\n\nuse ./...\n" } : { "rust/Cargo.toml": "[workspace]\nmembers = [\"*\"]\n" }

const sourceOf = (side: "go" | "rust", id: string) => side === "go" ? `go/${id}/${id}.go` : `rust/${id}/src/lib.rs`

const command = (side: "go" | "rust") =>
  side === "go"
    ? { id: "go", cwd: "go", run: "go test ./..." }
    : { id: "cargo", cwd: "rust", run: "cargo test --workspace" }

/** Five phases: pure `from`; hybrid with the bridge; callers move; `from` is removed; pure `to` edits. */
const shift = (seed: number, sides: Sides): ReadonlyArray<Step> => {
  const next = random(seed)
  const ids = Array.from({ length: 6 }, (_, i) => `m${Math.floor(next() * 1e6).toString(36)}${i}`)
  const [a, b, c, d, e, f] = ids as [string, string, string, string, string, string]
  const files = new Map<string, string>()
  const put = (entries: Readonly<Record<string, string>>) =>
    Object.entries(entries).forEach(([k, v]) => files.set(k, v))
  const edit = (path: string, index: number) => files.set(path, `${files.get(path) ?? ""}// edit ${index}\n`)
  const drop = (prefix: string) => [...files.keys()].filter((k) => k.startsWith(prefix)).forEach((k) => files.delete(k))
  const steps: Array<Step> = []
  let commands: Inventory["commands"] = [command(sides.from)]
  put(workspaceOf(sides.from))
  put(moduleOf(sides.from, a))
  put(moduleOf(sides.from, b))
  for (let index = 1; index <= 120; index++) {
    let target: string
    if (index <= 40) {
      target = sourceOf(sides.from, index % 2 === 0 ? a : b)
    } else if (index <= 60) {
      if (index === 41) {
        put(workspaceOf(sides.to))
        put(bridge(sides.to, sides.from))
        put(moduleOf(sides.to, c))
        commands = [command(sides.from), command(sides.to)]
      }
      // The bridge's producer changes on the hybrid faults: its consumer must run too.
      target = index === 47 || index === 58 ?
        (sides.to === "rust" ? "rust/bridge/src/lib.rs" : "go/bridge/main.go")
        : sourceOf(sides.to, c)
    } else if (index <= 80) {
      if (index === 61) put(moduleOf(sides.to, d))
      target = sourceOf(sides.to, index % 2 === 0 ? c : d)
    } else if (index <= 100) {
      if (index === 85) drop(`${sides.from}/${a}`)
      // The last manifest of `from` goes while its job stays: the job is kept as one coarse unit.
      if (index === 90) {
        drop(`${sides.from}/`)
        put({ [`${sides.from}/legacy.txt`]: "kept\n" })
      }
      if (index === 95) commands = [command(sides.to)]
      target = index < 90 ? sourceOf(sides.from, b) : index === 94 ? `${sides.from}/legacy.txt` : sourceOf(sides.to, d)
    } else {
      if (index === 101) {
        put(moduleOf(sides.to, e))
        put(moduleOf(sides.to, f))
      }
      target = sourceOf(sides.to, [c, d, e, f][index % 4]!)
    }
    if (files.has(target)) edit(target, index)
    else files.set(target, `// ${index}\n`)
    steps.push({
      index,
      tree: new Map(files),
      commands,
      fault: (FAULTS as ReadonlyArray<number>).includes(index) ? target : null
    })
  }
  return steps
}

const pluginOf = (side: "go" | "rust") => side === "go" ? "go-workspace" : "rust-cargo"

const run = (seed: number, sides: Sides) => {
  const steps = shift(seed, sides)
  const plans: Array<ReadonlyArray<LanguageUnit>> = steps.map((step) => planUnits(step.tree, step.commands))
  const ran = plans.map((plan, i) => (i === 0 ? plan.map((u) => u.id) : affected(plans[i - 1]!, plan)))
  return { steps, plans, ran }
}

describe("the Go to Rust technology shift (P12)", () => {
  for (const sides of [{ from: "go", to: "rust" }, { from: "rust", to: "go" }] as const) {
    it(`${sides.from} to ${sides.to}: detects, never reuses across languages, retires and catches every fault`, () => {
      for (const seed of [1, 2, 3, 4, 5]) {
        const { plans, ran, steps } = run(seed, sides)
        const has = (i: number, plugin: string) => plans[i - 1]!.some((u) => u.plugin === plugin)
        // The new language is detected on its first manifest, together with the old one.
        expect(has(40, pluginOf(sides.to))).toBe(false)
        expect([has(41, pluginOf(sides.from)), has(41, pluginOf(sides.to))]).toEqual([true, true])
        // No key is ever shared across plugins.
        const owners = new Map<string, Set<string>>()
        for (const unit of plans.flat()) {
          owners.set(unit.inputs, (owners.get(unit.inputs) ?? new Set()).add(unit.plugin))
        }
        expect([...owners.values()].every((set) => set.size === 1)).toBe(true)
        // The bridge's consumer depends on its producer by artifact, in either direction.
        const consumer = plans[46]!.find((u) => u.consumes.includes("libbridge"))!
        expect(consumer.plugin).toBe(pluginOf(sides.from))
        expect(consumer.deps).toEqual([plans[46]!.find((u) => u.produces.includes("libbridge"))!.id])
        // Every planted fault, the native bridge's included, runs the unit that holds it and its dependents.
        for (const index of FAULTS) {
          const step = steps[index - 1]!
          const holder = plans[index - 1]!.filter((u) => u.root === "." || step.fault!.startsWith(`${u.root}/`)).sort((
            x,
            y
          ) => y.root.length - x.root.length)[0]!
          expect(ran[index - 1]).toContain(holder.id)
          if (index === 47 || index === 58) expect(ran[index - 1]).toContain(consumer.id)
        }
        // The old language retires: its lingering job is one coarse unit until the job itself goes.
        expect(has(91, pluginOf(sides.from))).toBe(false)
        expect(plans[92]!.map((u) => u.id)).toContain(`coarse:${command(sides.from).id}`)
        expect(plans[99]!.some((u) => u.plugin === pluginOf(sides.from) || u.plugin === "coarse")).toBe(false)
        // Crate-level (or package-level) units run a fraction of the coarse arm on pure single-unit edits.
        const split = ran.slice(101, 120).reduce((sum, units) => sum + units.length, 0)
        const coarse = plans.slice(101, 120).reduce((sum, units) => sum + units.length, 0)
        expect(split).toBeLessThanOrEqual(coarse * 0.8)
      }
    })
  }

  it("holds no rule for any pair of languages", () => {
    // The code, without its comments: a comment may say what a plugin is for.
    const source = Fs.readFileSync(Path.join(import.meta.dirname, "../../src/adapters/Languages.ts"), "utf8")
      .replace(/\/\/[^\n]*/g, "")
    const cargo = source.slice(source.indexOf("const cargo ="), source.indexOf("const go ="))
    const go = source.slice(source.indexOf("const go ="), source.indexOf("const artifactsById"))
    expect(cargo).not.toMatch(/\bgo\b|cgo|go\.mod/i)
    expect(go).not.toMatch(/cargo|rust|Cargo\.toml/i)
    expect(source.slice(source.indexOf("export const planUnits"))).not.toMatch(/"(?:go-workspace|rust-cargo)"/)
  })
})
