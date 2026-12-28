import { Effect, Result } from "effect"
import { describe, expect, expectTypeOf, it } from "vitest"
import * as Bind from "../src/Bind.ts"
import type * as Contribution from "../src/Contribution.ts"
import * as Keys from "../src/Keys.ts"
import * as Load from "../src/Load.ts"
import * as When from "../src/When.ts"
import { host, minimal, owned, queueManifest } from "./support/hostFacts.ts"

const load = (candidates: ReadonlyArray<Load.Candidate>, facts: Load.HostFacts = host()) =>
  Effect.runPromise(Load.load(facts, candidates))

const builtIn = (manifest: unknown, flows?: ReadonlyArray<Load.OwnedFlow>): Load.Candidate =>
  flows === undefined ? { tier: "built-in", manifest } : { tier: "built-in", manifest, flows }

/** The refusals, as `[plugin, reason, path]`. */
const refusals = async (candidates: ReadonlyArray<Load.Candidate>, facts?: Load.HostFacts) =>
  (await load(candidates, facts)).refused.map((refusal) => [refusal.plugin, refusal.reason, refusal.path])

/** The queue manifest, changed by `edit`, loaded alone as a built-in. */
const queueWith = (edit: (manifest: any) => void, facts?: Load.HostFacts) => {
  const manifest = queueManifest()
  edit(manifest)
  return refusals([builtIn(manifest)], facts)
}

const row = {
  runId: "run-1",
  version: 3,
  execution: "exec-1",
  kind: "ask",
  prompt: "Which?",
  options: ["red", "green", "blue"],
  deadline: 0,
  question: true,
  approval: false,
  addressedTo: "will"
}

describe("the queue fixture", () => {
  it("keeps event labels separate through manifest loading and reports invalid overrides at their use", async () => {
    const manifest = queueManifest()
    const events = manifest.contributes.views[0].events
    manifest.$defs.Note.title = "Shared"
    events[1].payload.title = "Approval"
    events[2].payload.title = ""
    const loaded = await load([builtIn(manifest)])
    expect(loaded.refused).toEqual([])
    const notes = loaded.contributions.views[0]!.events.slice(1, 4)
    expect(notes.map((event) => "flow" in event ? event.payload?.title : undefined)).toEqual(["Approval", "", "Shared"])
    expect(manifest.$defs.Note.title).toBe("Shared")

    events[2].payload.description = 0
    expect(await refusals([builtIn(manifest)])).toEqual([
      ["queue", "invalid", "contributes.views[0].events[2].payload.description"]
    ])
  })

  it("decodes, checks and loads through the real loader", async () => {
    const { contributions, refused } = await load([builtIn(queueManifest())])
    expect(refused).toEqual([])
    expect(contributions.plugins).toEqual([{
      id: "queue",
      version: "0.1.0",
      title: "Queue",
      tier: "built-in",
      capabilities: [],
      uses: ["run/answer", "app/navigate"],
      owns: []
    }])
    const [view] = contributions.views
    expect(view).toMatchObject({ id: "queue/queue", plugin: "queue", tier: "built-in", reads: ["core/waits"] })
    expect(view!.events.map((event) => [event.name, "flow" in event && event.personOnly])).toEqual([
      ["option", true],
      ["approve", true],
      ["changes", true],
      ["reply", true],
      ["next", false],
      ["previous", false]
    ])
    expect(view!.events[0]).toMatchObject({
      payload: {
        type: "object",
        properties: { index: { type: "integer", minimum: 0, maximum: 8 } },
        required: ["index"],
        additionalProperties: false
      }
    })
    expect(contributions.slots).toMatchObject([{ id: "queue/nav", slot: "shell.nav", plugin: "queue" }])
    expect(contributions.commands).toMatchObject([{ id: "queue/open", flow: "app/navigate", slash: { name: "queue" } }])
    expect(contributions.keybindings.map((binding) => binding.key)).toEqual([
      "g q",
      "digit",
      "a",
      "r",
      "mod+enter",
      "j",
      "k"
    ])
    expect(contributions.keybindings[0]).toMatchObject({ command: "queue/open" })
    expect(contributions.keybindings[5]).toMatchObject({ view: "queue/queue", event: "next", personOnly: false })
  })

  it("answers option from the digit key through $key.index", async () => {
    const { contributions } = await load([builtIn(queueManifest())])
    const digit = contributions.keybindings[1] as Contribution.EventKeybinding
    expect(digit).toMatchObject({ view: "queue/queue", event: "option", personOnly: true })
    expect(When.evaluate(digit.when, { view: "queue/queue", item: row, focusInput: false })).toBe(true)
    expect(When.evaluate(digit.when, { view: "queue/queue", item: row, focusInput: true })).toBe(false)

    const pressed = Keys.match(digit.keys, [{ key: "2", meta: false, ctrl: false, alt: false, shift: false }], {
      mac: true
    })
    expect(pressed).toEqual({ matched: true, partial: false, index: 1 })

    const fields = Bind.bind(digit.fields, { item: row, event: undefined, key: { index: pressed.index! } })
    expect(fields).toEqual(Result.succeed({ index: 1 }))
    const option = contributions.views[0]!.events.find((event) => event.name === "option") as Contribution.FlowEvent
    const args = Bind.bind(option.args, { item: row, event: Result.getOrThrow(fields) })
    expect(args).toEqual(Result.succeed({ runId: "run-1", version: 3, execution: "exec-1", value: "green" }))
  })
})

describe("load refuses a plugin and loads the rest", () => {
  it("refuses an undecodable manifest, naming its id only when it reads as one", async () => {
    const throwing = new Proxy({}, {
      ownKeys: () => {
        throw new Error("hostile")
      },
      getOwnPropertyDescriptor: () => {
        throw new Error("hostile")
      }
    })
    const loaded = await load([
      builtIn({ ...minimal("bad"), extra: 1 }),
      builtIn(5),
      builtIn(null),
      builtIn({ id: "Not An Id" }),
      builtIn({}),
      builtIn(throwing),
      builtIn(minimal("fine"))
    ])
    expect(loaded.contributions.plugins.map((plugin) => plugin.id)).toEqual(["fine"])
    expect(loaded.refused.map((refusal) => [refusal.plugin, refusal.reason])).toEqual([
      [undefined, "invalid"],
      [undefined, "invalid"],
      [undefined, "invalid"],
      [undefined, "invalid"],
      [undefined, "invalid"],
      ["bad", "invalid"]
    ])
    expect(loaded.refused[5]!.path).toBe("extra")
    expect(loaded.refused[0]!.path).toBeUndefined()
  })

  it("refuses an unreadable or unmet api range", async () => {
    expect(
      await refusals([
        builtIn(minimal("later", { requires: { api: "^2.0.0" } })),
        builtIn(minimal("fuzzy", { requires: { api: "1.x" } }))
      ])
    ).toEqual([["fuzzy", "range_unreadable", "requires.api"], ["later", "incompatible", "requires.api"]])
  })

  it("refuses both plugins that share an id, never last-writer-wins", async () => {
    const { contributions, refused } = await load([builtIn(minimal("dup")), builtIn(minimal("dup"))])
    expect(contributions.plugins).toEqual([])
    expect(refused.map((refusal) => [refusal.plugin, refusal.reason, refusal.path])).toEqual([
      ["dup", "conflict", "id"],
      ["dup", "conflict", "id"]
    ])
  })

  describe("tier precedence", () => {
    const tiers: ReadonlyArray<Contribution.Tier> = ["built-in", "repository", "personal"]
    const flowsHost = host({ points: ["flows"] })

    for (const higher of tiers) {
      for (const lower of tiers.slice(tiers.indexOf(higher) + 1)) {
        for (const reverse of [false, true]) {
          it(`keeps ${higher} over ${lower} for a shared id (reverse=${reverse})`, async () => {
            const candidates: Array<Load.Candidate> = [
              { tier: higher, manifest: minimal("queue") },
              { tier: lower, manifest: minimal("queue") }
            ]
            const { contributions, refused } = await load(reverse ? candidates.reverse() : candidates)
            expect(contributions.plugins.map(({ id, tier }) => [id, tier])).toEqual([["queue", higher]])
            expect(refused).toMatchObject([{
              plugin: "queue",
              reason: "conflict",
              path: "id"
            }])
            expect(refused[0]!.detail).toContain(`${higher} plugin queue`)
            expect(refused[0]!.detail).toContain(`${lower} plugin queue`)
          })

          it(`preserves the valid ${higher} owner against a ${lower} shared flow (reverse=${reverse})`, async () => {
            const candidates: Array<Load.Candidate> = [
              { tier: higher, manifest: minimal("zz"), flows: [owned("aa/decide")] },
              { tier: lower, manifest: minimal("aa"), flows: [owned("aa/decide")] }
            ]
            // Repository owners must stay in their namespace too.
            if (higher === "repository") {
              candidates[0] = {
                tier: higher,
                manifest: minimal("aa"),
                flows: [owned("aa/decide")]
              }
            }
            if (higher === "repository") {
              candidates[1] = {
                tier: lower,
                manifest: minimal("zz"),
                flows: [owned("aa/decide")]
              }
            }
            const { contributions, refused } = await load(reverse ? candidates.reverse() : candidates, flowsHost)
            const winner = higher === "repository" ? "aa" : "zz"
            const loser = higher === "repository" ? "zz" : "aa"
            expect(contributions.plugins.map(({ id, tier, owns }) => [id, tier, owns]))
              .toEqual([[winner, higher, ["aa/decide"]]])
            expect(refused).toMatchObject([{
              plugin: loser,
              reason: higher === "repository" ? "invalid" : "conflict",
              path: "flows"
            }])
            if (higher === "built-in") {
              expect(refused[0]!.detail).toContain(`${higher} plugin ${winner}`)
              expect(refused[0]!.detail).toContain(`${lower} plugin ${loser}`)
            }
          })
        }
      }

      it(`refuses both ${higher} plugins sharing an id`, async () => {
        const { contributions, refused } = await load([
          { tier: higher, manifest: minimal("dup") },
          { tier: higher, manifest: minimal("dup") }
        ])
        expect(contributions.plugins).toEqual([])
        expect(refused.map(({ reason, path }) => [reason, path])).toEqual([
          ["conflict", "id"],
          ["conflict", "id"]
        ])
      })
    }

    it("does not let lower-tier duplicates displace a unique built-in or its dependent", async () => {
      const { contributions, refused } = await load([
        { tier: "personal", manifest: minimal("queue") },
        { tier: "repository", manifest: minimal("queue") },
        { tier: "repository", manifest: minimal("queue") },
        builtIn(minimal("dependent", { requires: { api: "*", plugins: { queue: "*" } } })),
        builtIn(minimal("queue"))
      ])
      expect(contributions.plugins.map(({ id }) => id)).toEqual(["queue", "dependent"])
      expect(refused.map(({ reason, path }) => [reason, path])).toEqual([
        ["conflict", "id"],
        ["conflict", "id"],
        ["conflict", "id"]
      ])
    })

    it("refuses tied highest-tier ids and all lower-tier copies", async () => {
      const { contributions, refused } = await load([
        builtIn(minimal("dup")),
        { tier: "personal", manifest: minimal("dup") },
        builtIn(minimal("dup"))
      ])
      expect(contributions.plugins).toEqual([])
      expect(refused.map(({ reason, path }) => [reason, path])).toEqual([
        ["conflict", "id"],
        ["conflict", "id"],
        ["conflict", "id"]
      ])
    })

    it("orders ready plugins by tier before id, preserving dependency order", async () => {
      const { contributions, refused } = await load([
        { tier: "personal", manifest: minimal("aa") },
        { tier: "repository", manifest: minimal("bb") },
        builtIn(minimal("zz")),
        builtIn(minimal("cc", { requires: { api: "*", plugins: { bb: "*" } } }))
      ])
      expect(refused).toEqual([])
      expect(contributions.plugins.map(({ id }) => id)).toEqual(["zz", "bb", "cc", "aa"])
    })

    it("protects a built-in flow even while its dependency is not ready", async () => {
      const { contributions, refused } = await load([
        { tier: "personal", manifest: minimal("aa"), flows: [owned("aa/decide")] },
        builtIn(minimal("triage", { requires: { api: "*", plugins: { zz: "*" } } }), [owned("aa/decide")]),
        builtIn(minimal("zz"))
      ], flowsHost)
      expect(contributions.plugins.map(({ id }) => id)).toEqual(["zz", "triage"])
      expect(refused).toMatchObject([{ plugin: "aa", reason: "conflict", path: "flows" }])
    })

    for (const tier of ["repository", "personal"] as const) {
      it(`requires a ${tier} owned flow to use its complete plugin namespace`, async () => {
        for (const tag of ["other/decide", "aa", "aaa/decide"]) {
          const { contributions, refused } = await load([
            { tier, manifest: minimal("aa"), flows: [owned(tag)] }
          ], flowsHost)
          expect(contributions.plugins).toEqual([])
          expect(refused).toMatchObject([{ plugin: "aa", reason: "invalid", path: "flows" }])
        }
        const { contributions, refused } = await load([
          { tier, manifest: minimal("aa"), flows: [owned("aa/decide")] }
        ], flowsHost)
        expect(refused).toEqual([])
        expect(contributions.plugins.map(({ owns }) => owns)).toEqual([["aa/decide"]])
      })
    }

    it("keeps the built-in triage owner when a personal plugin claims its flow", async () => {
      const { contributions, refused } = await load([
        { tier: "personal", manifest: minimal("aa"), flows: [owned("triage/decide")] },
        builtIn(minimal("triage"), [owned("triage/decide")])
      ], flowsHost)
      expect(contributions.plugins.map(({ id, owns }) => [id, owns])).toEqual([["triage", ["triage/decide"]]])
      expect(refused).toMatchObject([{ plugin: "aa", reason: "invalid", path: "flows" }])
    })

    it("reports one refusal when a plugin collides on multiple owned tags", async () => {
      const { contributions, refused } = await load([
        builtIn(minimal("first"), [owned("shared/a"), owned("shared/b")]),
        builtIn(minimal("second"), [owned("shared/a"), owned("shared/b")])
      ], flowsHost)
      expect(contributions.plugins).toEqual([])
      expect(refused.map(({ plugin, reason, path }) => [plugin, reason, path])).toEqual([
        ["first", "conflict", "flows"],
        ["second", "conflict", "flows"]
      ])
    })

    for (const invalidTier of ["repository", "personal"] as const) {
      for (const validTier of ["repository", "personal"] as const) {
        for (const reverse of [false, true]) {
          it(`ignores a foreign ${invalidTier} claim against a valid ${validTier} owner (reverse=${reverse})`, async () => {
            const candidates: Array<Load.Candidate> = [
              { tier: invalidTier, manifest: minimal("evil"), flows: [owned("victim/run"), owned("other/run")] },
              { tier: validTier, manifest: minimal("victim"), flows: [owned("victim/run")] }
            ]
            const { contributions, refused } = await load(reverse ? candidates.reverse() : candidates, flowsHost)
            expect(contributions.plugins.map(({ id, tier, owns }) => [id, tier, owns]))
              .toEqual([["victim", validTier, ["victim/run"]]])
            expect(refused).toMatchObject([{ plugin: "evil", reason: "invalid", path: "flows" }])
          })
        }
      }
    }

    it("checks flow namespaces before selecting a shared id", async () => {
      const { contributions, refused } = await load([
        { tier: "repository", manifest: minimal("victim"), flows: [owned("other/run")] },
        { tier: "personal", manifest: minimal("victim"), flows: [owned("victim/run")] }
      ], flowsHost)
      expect(contributions.plugins.map(({ id, tier }) => [id, tier])).toEqual([["victim", "personal"]])
      expect(refused).toMatchObject([{ plugin: "victim", reason: "invalid", path: "flows" }])
    })

    it("retains the built-in queue view when a repository plugin reuses its id", async () => {
      const { contributions, refused } = await load([
        { tier: "repository", manifest: minimal("queue") },
        builtIn(queueManifest())
      ])
      expect(contributions.views.map(({ id }) => id)).toEqual(["queue/queue"])
      expect(refused).toMatchObject([{ plugin: "queue", reason: "conflict", path: "id" }])
    })

    it("refuses both built-ins sharing a flow, retaining unrelated plugins", async () => {
      const candidates = [
        builtIn(minimal("first"), [owned("shared/decide")]),
        builtIn(minimal("second"), [owned("shared/decide")]),
        builtIn(minimal("unrelated"))
      ]
      for (const entries of [candidates, [...candidates].reverse()]) {
        const { contributions, refused } = await load(entries, flowsHost)
        expect(contributions.plugins.map(({ id }) => id)).toEqual(["unrelated"])
        expect(refused).toMatchObject([
          { plugin: "first", reason: "conflict", path: "flows" },
          { plugin: "second", reason: "conflict", path: "flows" }
        ])
        for (const entry of refused) {
          expect(entry.detail).toContain("built-in plugin first")
          expect(entry.detail).toContain("built-in plugin second")
        }
      }
    })
  })

  it("orders by requires.plugins, ties by id, and refuses cycles and what waits on them", async () => {
    const requires = (plugins: Record<string, string>) => ({ requires: { api: "^1.0.0", plugins } })
    const { contributions, refused } = await load([
      builtIn(minimal("zeta")),
      builtIn(minimal("alpha", requires({ zeta: "^1.0.0" }))),
      builtIn(minimal("one", requires({ two: "*" }))),
      builtIn(minimal("two", requires({ one: "*" }))),
      builtIn(minimal("three", requires({ one: "*", two: "*" })))
    ])
    expect(contributions.plugins.map((plugin) => plugin.id)).toEqual(["zeta", "alpha"])
    expect(refused.map((refusal) => [refusal.plugin, refusal.reason, refusal.path])).toEqual([
      ["one", "cycle", "requires.plugins"],
      ["three", "missing_dependency", "requires.plugins"],
      ["two", "cycle", "requires.plugins"]
    ])
  })

  it("refuses a missing, refused or out-of-range dependency", async () => {
    const requires = (plugins: Record<string, string>) => ({ requires: { api: "^1.0.0", plugins } })
    expect(
      await refusals(
        [
          builtIn(minimal("base")),
          builtIn(minimal("ghostly", requires({ ghost: "*" }))),
          builtIn(
            minimal("broken", {
              contributes: {
                cards: [{ kind: "broken/c", payload: {}, sizes: [], render: { kind: "blocks", blocks: [] } }]
              }
            })
          ),
          builtIn(minimal("leans", requires({ broken: "*" }))),
          builtIn(minimal("newer", requires({ base: "^2.0.0" }))),
          builtIn(minimal("vague", requires({ base: "1.x" })))
        ]
      )
    ).toEqual([
      ["broken", "unsupported_point", "contributes.cards"],
      ["ghostly", "missing_dependency", "requires.plugins.ghost"],
      ["leans", "missing_dependency", "requires.plugins.broken"],
      ["newer", "incompatible", "requires.plugins.base"],
      ["vague", "range_unreadable", "requires.plugins.base"]
    ])
  })

  it("refuses a reserved plugin id", async () => {
    expect(await refusals([builtIn(minimal("app"))])).toEqual([["app", "reserved", "id"]])
  })

  it("refuses a point the host does not fold, and accepts an empty one", async () => {
    expect(await queueWith(() => {}, host({ points: ["views", "slots", "commands"] }))).toEqual([
      ["queue", "unsupported_point", "contributes.keybindings"]
    ])
    expect(
      await refusals(
        [
          builtIn(minimal("cards", { contributes: { cards: [] } })),
          builtIn(
            minimal("carded", {
              contributes: {
                cards: [{ kind: "carded/c", payload: {}, sizes: [], render: { kind: "blocks", blocks: [] } }]
              }
            })
          )
        ],
        host({ points: ["cards"] as unknown as Load.HostFacts["points"] })
      )
    ).toEqual([["carded", "unsupported_point", "contributes.cards"]])
  })

  it("refuses owned flows on a host that does not load them", async () => {
    expect(
      await refusals([
        builtIn(minimal("dirs", { flows: ["flows"] })),
        builtIn(minimal("names", { owns: ["triage"] })),
        builtIn(minimal("given"), [owned("given/flow")])
      ])
    ).toEqual([
      ["dirs", "unsupported_point", "flows"],
      ["given", "unsupported_point", "flows"],
      ["names", "unsupported_point", "flows"]
    ])
  })

  it("refuses skills, which no host loads", async () => {
    expect(
      await refusals(
        [builtIn(minimal("skilled", { skills: ["skills"] })), builtIn(minimal("none", { skills: [] }))],
        host({ points: ["views", "slots", "commands", "keybindings", "flows"] })
      )
    ).toEqual([["skilled", "unsupported_point", "skills"]])
  })

  it("bounds the detail that names an unknown uses tag", async () => {
    const long = `a/${"b".repeat(50_000)}`
    const longest = `a/${"b".repeat(254)}`
    const { refused } = await load([
      { tier: "personal", manifest: minimal("echo", { uses: [long] }) },
      { tier: "personal", manifest: minimal("most", { uses: [longest] }) }
    ])
    expect(refused.map((refusal) => [refusal.plugin, refusal.reason, refusal.path])).toEqual([
      ["echo", "invalid", "uses[0]"],
      ["most", "undeclared_use", "uses[0]"]
    ])
    for (const refusal of refused) expect(refusal.detail.length).toBeLessThan(512)
  })

  describe("on a host that loads flows", () => {
    const flowsHost = (catalog: ReadonlyArray<readonly [string, Load.FlowFacts]> = []) =>
      host({
        points: ["views", "slots", "commands", "keybindings", "flows"],
        catalog: new Map([...host().catalog, ...catalog])
      })

    it("refuses an owned flow that is reserved, a system flow, already in the catalog or owned twice", async () => {
      const notify = owned("notify/send", { system: true })
      const triage = owned("triage/go")
      expect(
        await refusals(
          [
            builtIn(minimal("reserves", { flows: ["flows"] }), [owned("run/mine")]),
            builtIn(minimal("systemic", { flows: ["flows"] }), [notify]),
            builtIn(minimal("catalogued", { flows: ["flows"] }), [triage]),
            builtIn(minimal("twice", { flows: ["flows"] }), [owned("twice/x"), owned("twice/x")]),
            builtIn(minimal("first", { flows: ["flows"] }), [owned("shared/flow")]),
            builtIn(minimal("second", { flows: ["flows"] }), [owned("shared/flow")])
          ],
          flowsHost([["notify/send", notify], ["triage/go", triage]])
        )
      ).toEqual([
        ["catalogued", "conflict", "flows"],
        ["first", "conflict", "flows"],
        ["reserves", "reserved", "flows"],
        ["second", "conflict", "flows"],
        ["systemic", "conflict", "flows"],
        ["twice", "conflict", "flows"]
      ])
    })

    it("loads a plugin that uses another plugin's flow, with userOnly naming its person-only flows", async () => {
      const { contributions, refused } = await load(
        [
          builtIn(
            minimal("owner", { owns: ["mine"], userOnly: { "owner/mine": "Only the person decides." } }),
            [owned("owner/mine", { modelInvocable: false })]
          ),
          builtIn(
            minimal("borrower", {
              requires: { api: "^1.0.0", plugins: { owner: "^1.0.0" } },
              uses: ["owner/mine"],
              contributes: { commands: [{ id: "borrower/go", flow: "owner/mine", title: "Go", minimum: "anyone" }] }
            })
          )
        ],
        flowsHost()
      )
      expect(refused).toEqual([])
      expect(contributions.plugins.map((plugin) => [plugin.id, plugin.owns])).toEqual([
        ["owner", ["owner/mine"]],
        ["borrower", []]
      ])
      expect(contributions.commands).toMatchObject([{ id: "borrower/go", flow: "owner/mine", plugin: "borrower" }])
    })

    it("refuses capabilities past the ceiling or the tier, and a userOnly that disagrees", async () => {
      const fetching = owned("fetcher/get", { capabilities: ["net:fetch"] })
      expect(
        await refusals(
          [
            builtIn(minimal("fetcher", { flows: ["flows"] }), [fetching]),
            builtIn(minimal("caller", { uses: ["remote/fetch"] })),
            { tier: "repository", manifest: minimal("writer", { capabilities: ["write:repo"] }) },
            builtIn(minimal("silent", { flows: ["flows"] }), [owned("silent/ask", { modelInvocable: false })])
          ],
          flowsHost([["remote/fetch", owned("remote/fetch", { capabilities: ["net:fetch"] })]])
        )
      ).toEqual([
        ["caller", "capability_exceeded", "uses[0]"],
        ["fetcher", "capability_exceeded", "flows"],
        ["silent", "invalid", "userOnly"],
        ["writer", "capability_exceeded", "capabilities[0]"]
      ])
      const { refused } = await load(
        [{ tier: "repository", manifest: minimal("reader", { capabilities: ["read:repo"] }) }],
        flowsHost()
      )
      expect(refused).toEqual([])
    })
  })

  it("refuses an undeclared use, in uses or in a contribution", async () => {
    expect(await queueWith((manifest) => manifest.uses.push("ghost/flow"))).toEqual([
      ["queue", "undeclared_use", "uses[2]"]
    ])
    expect(await queueWith((manifest) => manifest.uses.pop())).toEqual([
      ["queue", "undeclared_use", "contributes.commands[0].flow"]
    ])
  })

  it("refuses a schema outside the closed subset or one that collects a secret", async () => {
    expect(await queueWith((manifest) => (manifest.$defs.Option.format = "date"))).toEqual([
      ["queue", "schema_unresolved", "$defs.Option.format"]
    ])
    expect(
      await queueWith((manifest) => (manifest.contributes.views[0].events[0].payload = { $ref: "#/$defs/Missing" }))
    ).toEqual([["queue", "schema_unresolved", "contributes.views[0].events[0].payload.$ref"]])
    expect(
      await queueWith((manifest) => (manifest.contributes.views[0].events[0].payload = { $ref: "https://x.test/s" }))
    ).toEqual([["queue", "schema_unresolved", "contributes.views[0].events[0].payload.$ref"]])
    expect(await queueWith((manifest) => (manifest.$defs.Note.properties.token = { type: "string" }))).toEqual([
      ["queue", "secret_field", "$defs.Note.properties.token"]
    ])
  })

  it("refuses a contribution id outside the plugin's namespace or taken twice", async () => {
    expect(await queueWith((manifest) => (manifest.contributes.views[0].id = "other/queue"))).toEqual([
      ["queue", "invalid", "contributes.views[0].id"]
    ])
    expect(await queueWith((manifest) => (manifest.contributes.commands[0].id = "core/open"))).toEqual([
      ["queue", "reserved", "contributes.commands[0].id"]
    ])
    expect(await queueWith((manifest) => (manifest.contributes.slots[0].id = "queue/queue"))).toEqual([
      ["queue", "conflict", "contributes.slots[0].id"]
    ])
  })

  it("refuses a view path that leaves the plugin's own path, or one another view of its scope holds", async () => {
    const view = (id: string, scope: "app" | "repository", path: string) => ({
      id: `routed/${id}`,
      title: "Routed",
      scope,
      path,
      sizes: ["full"],
      minimum: "anyone",
      render: { kind: "blocks", blocks: [] }
    })
    const routed = (...views: ReadonlyArray<ReturnType<typeof view>>) =>
      refusals([{ tier: "repository", manifest: minimal("routed", { contributes: { views } }) }])
    for (
      const path of ["../../settings?x=1#y", "/attacker.example/x", "a//b", "a/./b", "https:x", "a\\b", "x".repeat(129)]
    ) {
      expect(await routed(view("a", "app", path)), path).toEqual([["routed", "invalid", "contributes.views[0].path"]])
    }
    expect(
      await routed(
        view("a", "app", ""),
        view("b", "app", "lanes/today"),
        view("c", "repository", ""),
        view("d", "repository", "lanes/today")
      )
    ).toEqual([])
    expect(await routed(view("a", "repository", "same"), view("b", "repository", "same"))).toEqual([
      ["routed", "conflict", "contributes.views[1].path"]
    ])
  })

  it("bounds the schemas one manifest inlines together, however often a $ref repeats", async () => {
    // A10 inlines to 15,347 bytes; the defs and two aliases fit 64 KiB, the third overdraws it.
    const defs: Record<string, unknown> = { A0: {} }
    for (let level = 1; level <= 10; level++) {
      defs[`A${level}`] = { anyOf: [{ $ref: `#/$defs/A${level - 1}` }, { $ref: `#/$defs/A${level - 1}` }] }
    }
    for (let alias = 0; alias < 1_500; alias++) defs[`B${alias}`] = { $ref: "#/$defs/A10" }
    expect(await refusals([{ tier: "repository", manifest: minimal("aliased", { $defs: defs }) }])).toEqual([
      ["aliased", "invalid", "$defs.B2"]
    ])
  })

  it("refuses a view whose minimum is below a flow it dispatches", async () => {
    expect(await queueWith((manifest) => (manifest.contributes.views[0].minimum = "guest"))).toEqual([
      ["queue", "minimum_below_flow", "contributes.views[0].minimum"]
    ])
  })

  it("refuses a query the plugin may not read, and accepts its own", async () => {
    expect(await queueWith((manifest) => manifest.contributes.views[0].reads.push("other/rows"))).toEqual([
      ["queue", "invalid", "contributes.views[0].reads[1]"]
    ])
    expect(await queueWith((manifest) => manifest.contributes.slots[0].reads.push("queue/mine"))).toEqual([])
  })

  it("refuses a component render outside the build", async () => {
    expect(await refusals([{ tier: "repository", manifest: queueManifest() }])).toEqual([
      ["queue", "unsupported_point", "contributes.views[0].render"]
    ])
    const slotOnly = minimal("slotted", {
      contributes: {
        slots: [{ slot: "shell.nav", id: "slotted/nav", minimum: "anyone", render: { kind: "component", export: "X" } }]
      }
    })
    expect(await refusals([{ tier: "personal", manifest: slotOnly }])).toEqual([
      ["slotted", "unsupported_point", "contributes.slots[0].render"]
    ])
  })

  it("refuses an event declared twice", async () => {
    expect(await queueWith((manifest) => (manifest.contributes.views[0].events[5].name = "next"))).toEqual([
      ["queue", "conflict", "contributes.views[0].events[5].name"]
    ])
  })

  it("refuses args that reference a field the reads or the payload lack", async () => {
    const args = (edit: (args: any) => void) =>
      queueWith((manifest) => edit(manifest.contributes.views[0].events[0].args))
    expect(await args((value) => (value.runId = "$item.nope"))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.runId"]
    ])
    expect(await args((value) => (value.runId = "$item"))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.runId"]
    ])
    expect(await args((value) => (value.runId = "$event.nope"))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.runId"]
    ])
    expect(await args((value) => (value.value = "$item.options[$event.nope]"))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.value"]
    ])
    expect(await args((value) => (value.value = "$key.nope"))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.value"]
    ])
    expect(await args((value) => (value.value = "$bogus"))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.value"]
    ])
    expect(await args((value) => (value.extra = 1))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.extra"]
    ])
    expect(await args((value) => (value.value = "$key.index"))).toEqual([])
  })

  it("checks a reference's whole path against the row and payload schemas", async () => {
    const args = (edit: (args: any) => void) =>
      queueWith((manifest) => edit(manifest.contributes.views[0].events[0].args))
    expect(await args((value) => (value.runId = "$item.runId.length"))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.runId"]
    ])
    expect(await args((value) => (value.value = "$item.options.length"))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.value"]
    ])
    expect(await args((value) => (value.value = "$item.version[0]"))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.value"]
    ])
    expect(await args((value) => (value.value = "$event.index.x"))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.value"]
    ])
    expect(await args((value) => (value.value = "$item.options[0]"))).toEqual([])
  })

  it("checks literal args against the flow's payload, and that every required field is filled", async () => {
    const args = (edit: (args: any) => void) =>
      queueWith((manifest) => edit(manifest.contributes.views[0].events[0].args))
    expect(await args((value) => (value.version = "three"))).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args.version"]
    ])
    expect(await args((value) => (value.version = 3))).toEqual([])
    expect(await args((value) => delete value.execution)).toEqual([
      ["queue", "invalid", "contributes.views[0].events[0].args"]
    ])
  })

  it("treats a flow payload without required as requiring nothing, and refuses fields an event has no payload for", async () => {
    const facts = (payload?: any): Load.FlowFacts => ({
      capabilities: [],
      minimum: "anyone",
      personOnly: false,
      system: false,
      ...(payload === undefined ? {} : { payload })
    })
    const manifest = (fields?: Record<string, unknown>) =>
      minimal("notes", {
        uses: ["notes/add"],
        contributes: {
          views: [{
            id: "notes/list",
            title: "Notes",
            scope: "app",
            path: "notes",
            sizes: ["full"],
            minimum: "anyone",
            render: { kind: "blocks", blocks: [] },
            events: [{ name: "add", flow: "notes/add", args: { text: "hello" } }]
          }],
          keybindings: [{
            key: "n",
            event: "add",
            when: "view == notes/list",
            ...(fields === undefined ? {} : { fields })
          }]
        }
      })
    const named = host({ catalog: new Map([["notes/add", facts({ properties: { text: {} } })]]) })
    expect(await refusals([builtIn(manifest())], named)).toEqual([])
    expect(await refusals([builtIn(manifest({ text: "x" }))], named)).toEqual([
      ["notes", "invalid", "contributes.keybindings[0].fields.text"]
    ])
  })

  it("loads a flow event with no payload whose flow declares none", async () => {
    const notes = { capabilities: [], minimum: "anyone" as const, personOnly: false, system: false }
    const { contributions, refused } = await load(
      [
        builtIn(
          minimal("notes", {
            uses: ["notes/add"],
            contributes: {
              views: [{
                id: "notes/list",
                title: "Notes",
                scope: "app",
                path: "notes",
                sizes: ["full"],
                minimum: "anyone",
                render: { kind: "blocks", blocks: [] },
                events: [{ name: "add", flow: "notes/add", args: { anything: "goes" } }]
              }, {
                id: "notes/empty",
                title: "Empty",
                scope: "repository",
                path: "empty",
                sizes: ["inline"],
                minimum: "anyone",
                render: { kind: "view", module: "views/empty.tsx" }
              }],
              commands: [{ id: "notes/add", flow: "notes/add", title: "Add", minimum: "anyone", args: { x: 1 } }],
              keybindings: [{ key: "n", event: "add", when: "view == notes/list" }]
            }
          })
        )
      ],
      host({ catalog: new Map([["notes/add", notes]]) })
    )
    expect(refused).toEqual([])
    expect(contributions.views.map((view) => view.events)).toEqual([[{
      name: "add",
      flow: "notes/add",
      args: { anything: "goes" },
      personOnly: false
    }], []])
    expect(contributions.keybindings).toMatchObject([{ event: "add", fields: {}, personOnly: false }])
  })

  it("refuses a slot whose when is outside the grammar, and a seventh header entry", async () => {
    expect(await queueWith((manifest) => (manifest.contributes.slots[0].when = "item.a || item.b"))).toEqual([
      ["queue", "invalid", "contributes.slots[0].when"]
    ])
    expect(await queueWith((manifest) => (manifest.contributes.slots[0].when = "view == queue/queue"))).toEqual([])
    const headers = (id: string, count: number) =>
      minimal(id, {
        contributes: {
          slots: Array.from({ length: count }, (_, index) => ({
            slot: "shell.header",
            id: `${id}/h${index}`,
            order: count - index,
            minimum: "anyone",
            render: { kind: "blocks", blocks: [] }
          }))
        }
      })
    const { contributions, refused } = await load([builtIn(headers("aa", 4)), builtIn(headers("bb", 3))])
    expect(refused.map((refusal) => [refusal.plugin, refusal.reason, refusal.path])).toEqual([
      ["bb", "conflict", "contributes.slots[2].slot"]
    ])
    expect(contributions.slots.map((slot) => slot.id)).toEqual(["aa/h3", "aa/h2", "aa/h1", "aa/h0"])
    expect((await load([builtIn(headers("aa", 3)), builtIn(headers("bb", 3))])).refused).toEqual([])
  })

  it("sorts slots by slot, then order (absent is 0), then id", async () => {
    const slot = (name: string, id: string, order?: number) => ({
      slot: name,
      id,
      minimum: "anyone",
      render: { kind: "blocks", blocks: [] },
      ...(order === undefined ? {} : { order })
    })
    const { contributions } = await load([
      builtIn(minimal("ss", {
        contributes: {
          slots: [
            slot("repo.tabs", "ss/tab", 5),
            slot("shell.nav", "ss/b"),
            slot("shell.nav", "ss/a"),
            slot("shell.nav", "ss/neg", -1),
            slot("shell.nav", "ss/c"),
            slot("shell.nav", "ss/z", 0),
            slot("branch.pane", "ss/pane")
          ]
        }
      }))
    ])
    expect(contributions.slots.map((entry) => entry.id)).toEqual([
      "ss/pane",
      "ss/tab",
      "ss/neg",
      "ss/a",
      "ss/b",
      "ss/c",
      "ss/z"
    ])
  })

  it("refuses command args that bind, fail the flow's payload, or a slash name taken twice", async () => {
    const command = (edit: (command: any) => void) => queueWith((manifest) => edit(manifest.contributes.commands[0]))
    expect(await command((value) => (value.args = { to: "$item.runId" }))).toEqual([
      ["queue", "invalid", "contributes.commands[0].args"]
    ])
    expect(await command((value) => (value.args = { to: 5 }))).toEqual([
      ["queue", "invalid", "contributes.commands[0].args"]
    ])
    expect(await command((value) => delete value.args)).toEqual([["queue", "invalid", "contributes.commands[0].args"]])
    expect(
      await queueWith((manifest) =>
        manifest.contributes.commands.push({ ...manifest.contributes.commands[0], id: "queue/again" })
      )
    ).toEqual([["queue", "conflict", "contributes.commands[1].slash.name"]])
    expect(await command((value) => delete value.slash)).toEqual([])
    const other = minimal("other", {
      uses: ["app/navigate"],
      contributes: {
        commands: [{
          id: "other/open",
          flow: "app/navigate",
          args: { to: "/" },
          title: "Other",
          minimum: "anyone",
          slash: { name: "queue" }
        }]
      }
    })
    expect(await refusals([builtIn(queueManifest()), builtIn(other)])).toEqual([
      ["queue", "conflict", "contributes.commands[0].slash.name"]
    ])
    // A name the host's own commands hold is taken too: a plugin never shadows a core command.
    expect(await refusals([builtIn(queueManifest())], { ...host(), slash: ["queue"] })).toEqual([
      ["queue", "conflict", "contributes.commands[0].slash.name"]
    ])
    expect(await refusals([builtIn(queueManifest())], { ...host(), slash: ["status"] })).toEqual([])
  })

  it("refuses a keybinding outside the key or when grammar, or naming nothing declared", async () => {
    const binding = (index: number, edit: (binding: any) => void) =>
      queueWith((manifest) => edit(manifest.contributes.keybindings[index]))
    expect(await binding(0, (value) => (value.key = "g g g"))).toEqual([
      ["queue", "invalid", "contributes.keybindings[0].key"]
    ])
    expect(await binding(1, (value) => (value.when = "item.a || item.b"))).toEqual([
      ["queue", "invalid", "contributes.keybindings[1].when"]
    ])
    expect(await binding(0, (value) => (value.command = "queue/nope"))).toEqual([
      ["queue", "invalid", "contributes.keybindings[0].command"]
    ])
    expect(await binding(5, (value) => (value.when = "!focus.input"))).toEqual([
      ["queue", "invalid", "contributes.keybindings[5].when"]
    ])
    expect(await binding(5, (value) => (value.when = "view == queue/other"))).toEqual([
      ["queue", "invalid", "contributes.keybindings[5].when"]
    ])
    expect(await binding(5, (value) => (value.event = "nope"))).toEqual([
      ["queue", "invalid", "contributes.keybindings[5].event"]
    ])
  })

  it("refuses an event key whose fields are not the event's, or not from $key.index on a digit", async () => {
    const binding = (index: number, edit: (binding: any) => void) =>
      queueWith((manifest) => edit(manifest.contributes.keybindings[index]))
    expect(await binding(1, (value) => (value.fields.bogus = 1))).toEqual([
      ["queue", "invalid", "contributes.keybindings[1].fields.bogus"]
    ])
    expect(await binding(1, (value) => (value.fields.index = "$item.version"))).toEqual([
      ["queue", "invalid", "contributes.keybindings[1].fields.index"]
    ])
    expect(await binding(1, (value) => (value.key = "x"))).toEqual([
      ["queue", "invalid", "contributes.keybindings[1].fields.index"]
    ])
    expect(await binding(1, (value) => (value.fields.index = "$nope"))).toEqual([
      ["queue", "invalid", "contributes.keybindings[1].fields.index"]
    ])
    expect(await binding(5, (value) => (value.fields = { index: 1 }))).toEqual([
      ["queue", "invalid", "contributes.keybindings[5].fields.index"]
    ])
  })

  it("checks a key's fields against the event's payload, every digit $key.index can fill included", async () => {
    const digit = (edit: (manifest: any) => void) => queueWith(edit)
    expect(await digit((manifest) => (manifest.contributes.keybindings[1].fields.index = "bad"))).toEqual([
      ["queue", "invalid", "contributes.keybindings[1].fields.index"]
    ])
    expect(await digit((manifest) => (manifest.contributes.keybindings[1].fields.index = 9))).toEqual([
      ["queue", "invalid", "contributes.keybindings[1].fields.index"]
    ])
    expect(
      await digit((manifest) => {
        manifest.contributes.keybindings[1].key = "x"
        manifest.contributes.keybindings[1].fields.index = 3
      })
    ).toEqual([])
    expect(await digit((manifest) => (manifest.$defs.Option.properties.index.maximum = 5))).toEqual([
      ["queue", "invalid", "contributes.keybindings[1].fields.index"]
    ])
    expect(await digit((manifest) => (manifest.$defs.Option.properties.index.type = "string"))).toEqual([
      ["queue", "invalid", "contributes.keybindings[1].fields.index"]
    ])
  })

  it("lets only a built-in's command run a person-only flow: a plugin can't dress a person-only act as a command", async () => {
    const answering = (tier: Contribution.Tier) =>
      ({
        tier,
        manifest: minimal("asker", {
          uses: ["run/answer"],
          contributes: {
            commands: [{
              id: "asker/go",
              flow: "run/answer",
              title: "Open",
              minimum: "member",
              args: { runId: "r", version: 1, execution: "e", value: "yes" }
            }]
          }
        })
      }) as Load.Candidate
    expect(await refusals([answering("repository")])).toEqual([["asker", "invalid", "contributes.commands[0].flow"]])
    expect(await refusals([answering("personal")])).toEqual([["asker", "invalid", "contributes.commands[0].flow"]])
    expect(await refusals([answering("built-in")])).toEqual([])
  })

  it("refuses a key bound to another plugin's command: it would run a flow outside the binder's uses", async () => {
    const borrower = minimal("zz", { contributes: { keybindings: [{ key: "z", command: "queue/open" }] } })
    const { contributions, refused } = await load([builtIn(borrower), builtIn(queueManifest())])
    expect(refused.map((refusal) => [refusal.plugin, refusal.reason, refusal.path])).toEqual([
      ["zz", "invalid", "contributes.keybindings[0].command"]
    ])
    expect(contributions.plugins.map((plugin) => plugin.id)).toEqual(["queue"])
  })
})

describe("plugin flow dependency admission", () => {
  for (const [owner, consumer] of [["aa", "zz"], ["zz", "aa"]] as const) {
    for (const reverse of [false, true]) {
      it(`requires the actual flow owner regardless of order (${owner}, reverse=${reverse})`, async () => {
        const candidates = [
          builtIn(minimal(owner), [owned("shared/act")]),
          builtIn(minimal(consumer, { uses: ["shared/act"] }))
        ]
        const result = await load(reverse ? candidates.reverse() : candidates, host({ points: ["flows"] }))
        expect(result.contributions.plugins.map(({ id }) => id)).toEqual([owner])
        expect(result.refused).toMatchObject([{
          plugin: consumer,
          reason: "missing_dependency",
          path: "uses[0]"
        }])
        expect(result.refused[0]!.detail).toContain(owner)
      })
    }
    it(`loads a declared dependency on ${owner} and an own-flow use`, async () => {
      const result = await load([
        builtIn(minimal(consumer, { uses: ["shared/act"], requires: { api: "*", plugins: { [owner]: "*" } } })),
        builtIn(minimal(owner, { uses: ["shared/act"] }), [owned("shared/act")])
      ], host({ points: ["flows"] }))
      expect(result.refused).toEqual([])
      expect(result.contributions.plugins.map(({ id }) => id)).toEqual([owner, consumer])
    })
  }

  it("identifies a refused owner's undeclared use as a missing dependency", async () => {
    const result = await load([
      builtIn(minimal("zz", { capabilities: ["denied"] }), [owned("zz/act")]),
      builtIn(minimal("aa", { uses: ["zz/act"] }))
    ], host({ points: ["flows"], tierCap: { ...host().tierCap, "built-in": () => false } }))
    expect(result.refused).toMatchObject([
      { plugin: "aa", reason: "missing_dependency", path: "uses[0]" },
      { plugin: "zz", reason: "capability_exceeded" }
    ])
  })
})

describe("loader contribution vocabulary", () => {
  it("attributes an unimplemented point to the loader, even when an untyped host advertises it", async () => {
    const result = await load([builtIn(minimal("carded", {
      contributes: {
        cards: [{ kind: "carded/c", payload: {}, sizes: [], render: { kind: "blocks", blocks: [] } }]
      }
    }))], host({ points: ["cards"] as unknown as Load.HostFacts["points"] }))
    expect(result.refused).toMatchObject([{ reason: "unsupported_point", path: "contributes.cards" }])
    expect(result.refused[0]!.detail).toBe(
      "this loader does not fold cards yet; loadable points: views, slots, commands, keybindings, flows"
    )
  })
})

it("types the host points from the loader's runtime vocabulary", () => {
  expectTypeOf<Load.HostFacts["points"][number]>().toEqualTypeOf<Load.LoadablePoint>()
  expectTypeOf<Load.LoadablePoint>().toEqualTypeOf<"views" | "slots" | "commands" | "keybindings" | "flows">()
  expect(Load.loadablePoints).toEqual(["views", "slots", "commands", "keybindings", "flows"])
  expect(Object.isFrozen(Load.loadablePoints)).toBe(true)
})

describe("slot events", () => {
  const slotWith = (render: object, event: object) =>
    minimal("slotted", {
      uses: ["run/answer"],
      contributes: { slots: [{ slot: "app.home", id: "slotted/home", minimum: "member", render, events: [event] }] }
    })
  const component = { kind: "component", export: "Form" }
  const event = {
    name: "submit",
    flow: "run/answer",
    args: { runId: "run", version: 1, execution: "execution", value: "yes" }
  }

  it("admits a person-only form event in a built-in component slot", async () => {
    const { contributions, refused } = await load([builtIn(slotWith(component, event))])
    expect(refused).toEqual([])
    expect(contributions.slots).toMatchObject([{
      slot: "app.home",
      events: [{ name: "submit", flow: "run/answer", personOnly: true }]
    }])
  })

  it("refuses person-only slot events in declarative or externally installed components", async () => {
    const render = { kind: "blocks", blocks: [] }
    for (const tier of ["built-in", "personal", "repository"] as const) {
      expect(await refusals([{ tier, manifest: slotWith(render, event) }])).toEqual([
        ["slotted", "unsupported_point", "contributes.slots[0].events[0]"]
      ])
    }
    expect(await refusals([{ tier: "personal", manifest: slotWith(component, event) }])).toEqual([
      ["slotted", "unsupported_point", "contributes.slots[0].render"]
    ])
  })

  it("refuses local slot events and item references", async () => {
    const local = slotWith(component, { name: "local", local: true })
    expect(await refusals([builtIn(local)])).toEqual([["slotted", "invalid", "contributes.slots[0].events[0]"]])
    const item = slotWith(component, { ...event, args: { ...event.args, runId: "$item.runId" } })
    expect(await refusals([builtIn(item)])).toEqual([[
      "slotted",
      "invalid",
      "contributes.slots[0].events[0].args.runId"
    ]])
  })
})
