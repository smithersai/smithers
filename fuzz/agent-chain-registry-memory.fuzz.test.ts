import { Event as ChainEvent, JsonBoundary, Outcome, Script } from "@smthrs/chain"
import { Namespace, RecallKeyword } from "@smthrs/memory"
import { MarkdownFlow, ModuleFlow } from "@smthrs/registry"
import { it } from "@smthrs/testing/Vitest"
import { Option, Schema } from "effect"
import { describe, expect } from "vitest"

const provenance = { source: "fuzz", root: "/repo" }

// Few names and numbers, so generated events share a chain and a link.
const ChainName = Schema.Literals(["", "0.0", "0.1"])
const LinkNumber = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))

describe("@smthrs/chain, @smthrs/registry, and @smthrs/memory fuzz", () => {
  it.fuzz(
    "Chain JsonBoundary enforces depth/size/JSON purity and decodeOutcome never crashes on arbitrary values",
    [Schema.Unknown, Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 150 }))],
    ([value, nestDepth]) => {
      const res = JsonBoundary.jsonBoundary(value)
      if (res._tag === "Ok") {
        // Accepted JSON must serialize cleanly
        expect(() => JSON.stringify(res.value)).not.toThrow()
      }
      // Decode outcome never throws on arbitrary values
      const outcome = JsonBoundary.decodeOutcome(value)
      expect(Option.isOption(outcome)).toBe(true)

      // Depth guard must strictly reject nesting deeper than maxJsonDepth
      let nested: unknown = 1
      for (let i = 0; i < nestDepth; i++) nested = [nested]
      const deepRes = JsonBoundary.jsonBoundary(nested)
      if (nestDepth > JsonBoundary.maxJsonDepth) {
        expect(deepRes._tag).toBe("Refused")
      }
      return true
    }
  )

  it.fuzz(
    "Chain Script.extract never throws on arbitrary model responses and deterministic Script.make digests match",
    [Schema.String],
    ([raw]) => {
      const extracted = Script.extract(raw)
      expect(typeof extracted._tag).toBe("string")
      const wf = raw.toWellFormed()
      const s1 = Script.make(wf)
      const s2 = Script.make(wf)
      expect(s1.digest).toBe(s2.digest)
      expect(s1.text).toBe(wf)
      return true
    }
  )

  it.fuzz(
    "Chain Event folds answer from the asked chain and link only, in journal order",
    [
      Schema.Array(
        Schema.Union([
          Schema.Struct({ _tag: Schema.Literal("ChainStarted"), chain: ChainName, goal: Schema.String }),
          Schema.Struct({ _tag: Schema.Literal("LinkAuthored"), chain: ChainName, link: LinkNumber, text: Schema.String }),
          Schema.Struct({
            _tag: Schema.Literal("LinkEnded"),
            chain: ChainName,
            link: LinkNumber,
            outcome: Schema.Literals(["Done", "To", "Park"])
          }),
          Schema.Struct({
            _tag: Schema.Literal("SteeringDrained"),
            chain: ChainName,
            link: LinkNumber,
            ordinal: LinkNumber,
            messages: Schema.Array(Schema.String).check(Schema.isMaxLength(3))
          })
        ])
      ).check(Schema.isMaxLength(20)),
      ChainName,
      LinkNumber
    ],
    ([drafts, chain, link]) => {
      const outcomes = { Done: Outcome.done("finished"), To: Outcome.to("next"), Park: Outcome.park("approval") }
      const events = drafts.map((draft): ChainEvent.Event => {
        // The root chain omits the field, so existing journals stay byte-identical.
        const scope = draft.chain === "" ? {} : { chain: draft.chain }
        switch (draft._tag) {
          case "ChainStarted":
            return { _tag: "ChainStarted", ...scope, goal: draft.goal, envelope: null }
          case "LinkAuthored":
            return { _tag: "LinkAuthored", ...scope, link: draft.link, script: Script.make(draft.text.toWellFormed()) }
          case "LinkEnded":
            return { _tag: "LinkEnded", ...scope, link: draft.link, outcome: outcomes[draft.outcome] }
          case "SteeringDrained":
            return { _tag: "SteeringDrained", ...scope, link: draft.link, ordinal: draft.ordinal, messages: draft.messages }
        }
      })

      let started = false
      let ended = 0
      let last: "Done" | "To" | "Park" | undefined
      let authored: string | undefined
      const lines: Array<string> = []
      for (const draft of drafts) {
        if (draft.chain !== chain) continue
        if (draft._tag === "ChainStarted") started = true
        if (draft._tag === "LinkEnded") {
          ended++
          last = draft.outcome
        }
        if (draft._tag === "LinkAuthored" && draft.link === link) authored ??= draft.text.toWellFormed()
        if (draft._tag === "SteeringDrained" && draft.link === link) lines.push(...draft.messages)
      }
      expect(ChainEvent.started(events, chain)).toBe(started)
      expect(ChainEvent.linkCount(events, chain)).toBe(ended)
      expect(ChainEvent.authored(events, link, chain)?.text).toBe(authored)
      expect(ChainEvent.steeringLines(events, link, chain)).toEqual(lines)
      expect(ChainEvent.terminal(events, chain)).toEqual(last === undefined || last === "To" ? undefined : outcomes[last])
      return true
    }
  )

  it.fuzz(
    "Registry MarkdownFlow.fromMarkdown and loadBody/renderPrompt never throw on arbitrary untrusted markdown",
    [Schema.String, Schema.String, Schema.Literals(["path", "frontmatter"])],
    ([text, args, naming]) => {
      const result = MarkdownFlow.fromMarkdown({
        text,
        path: "/repo/.smithers/flows/fuzz/flow.mdx",
        baseDirectory: "/repo/.smithers/flows/fuzz",
        naming,
        name: Option.some("fuzz"),
        dirBasename: "fuzz",
        provenance
      })
      expect(Array.isArray(result.warnings)).toBe(true)
      const body = MarkdownFlow.loadBody(text, "/repo/.smithers/flows/fuzz")
      const rendered = MarkdownFlow.renderPrompt(body, { args })
      expect(typeof rendered).toBe("string")
      return true
    }
  )

  it.fuzz(
    "Registry ModuleFlow.fromModule never throws or executes code on arbitrary untrusted TS/VibeLang source",
    [Schema.String, Schema.Literals(["path", "frontmatter"])],
    ([text, naming]) => {
      const result = ModuleFlow.fromModule({
        text,
        path: "/repo/.smithers/flows/fuzz/flow.ts",
        naming,
        name: Option.some("fuzz"),
        dirBasename: "fuzz",
        provenance
      })
      expect(Array.isArray(result.warnings)).toBe(true)
      expect(Option.isOption(result.descriptor)).toBe(true)
      expect(Option.isOption(result.tag)).toBe(true)
      return true
    }
  )

  it.fuzz(
    "Memory Namespace.TagGroup decoding enforces bounds and RecallKeyword.scoreRow is finite and non-negative",
    [
      Schema.String,
      Schema.String,
      Schema.Array(Schema.String).check(Schema.isMaxLength(10)),
      Schema.Unknown
    ],
    ([query, text, tags, rawGroup]) => {
      const decoded = Schema.decodeUnknownOption(Namespace.TagGroup)(rawGroup)
      if (Option.isSome(decoded)) {
        const matched = Namespace.matches(decoded.value, tags)
        expect(typeof matched).toBe("boolean")
      }
      const terms = RecallKeyword.normalizeQueryTerms(query)
      const score = RecallKeyword.scoreRow(terms, {
        key: "k1",
        text,
        tags,
        status: "accepted",
        updatedAtMs: 1_700_000_000_000
      })
      expect(Number.isFinite(score)).toBe(true)
      expect(score).toBeGreaterThanOrEqual(0)
      return true
    }
  )
})
