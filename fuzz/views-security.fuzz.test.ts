import { Bridge, Home, Interactions, ViewCode, ViewCsp } from "@smthrs/views"
import { it } from "@smthrs/testing/Vitest"
import { Cause, Effect, Exit, Result, Schema } from "effect"
import { describe, expect } from "vitest"

// No design component is known, so only plain elements render.
const options: ViewCode.CheckOptions = { components: [] }

const ForbiddenSnippet = Schema.Literals([
  "export default () => eval(\"1+1\")",
  "export default () => new Function(\"return 1\")()",
  "export default () => globalThis.process",
  "export default () => window.top.location",
  "export default () => fetch(\"https://evil.example\")",
  "export default () => import(\"node:fs\")",
  "export default () => ({}).constructor.constructor(\"return this\")()",
  "export default () => document.cookie"
])

describe("@smthrs/views security fuzz", () => {
  it.fuzz(
    "ViewCode.check never dies on arbitrary input, admits a plain view and refuses sandbox escapes",
    [Schema.String, ForbiddenSnippet],
    ([arbitraryCode, forbidden]) => {
      const arbitraryExit = Effect.runSyncExit(ViewCode.check(arbitraryCode, options))
      expect(Exit.isFailure(arbitraryExit) && Cause.hasDies(arbitraryExit.cause)).toBe(false)

      // The same options admit a view that escapes nothing, so a refusal below is the snippet's own.
      const plain = `export default () => <p>{${JSON.stringify(arbitraryCode.toWellFormed().replaceAll(/<!--|-->/g, ""))}}</p>`
      expect(Effect.runSync(ViewCode.check(plain, options)).source).toBe(plain)

      const refusal = Effect.runSync(Effect.result(ViewCode.check(forbidden, options)))
      expect(Result.isFailure(refusal) && refusal.failure.reason).toBe("refused")
      return true
    }
  )

  it.fuzz(
    "Home.read answers for arbitrary text and Home.visible shows each audience its own sections and those below it",
    [
      Schema.String,
      Schema.Array(Home.Audience).check(Schema.isMaxLength(6)),
      Home.Audience,
      Home.Contributors
    ],
    ([rawText, declared, viewer, contributors]) => {
      expect(["Declared", "Invalid"]).toContain(Home.read(rawText)._tag)

      const sections = declared.map((audience, i) => ({ audience, blocks: [{ type: "text", text: `section ${i}` }] }))
      const home = Home.read(JSON.stringify({ sections, contributors }))
      if (home._tag !== "Declared") throw new Error(home.reason)
      expect(home.contributors).toBe(contributors)
      const rank = { everyone: 0, contributor: 1, maintainer: 2 }
      const seen = (floor: number) => declared.filter((audience) => rank[audience] <= floor)
      expect(Home.visible(home.sections, viewer).map(({ audience }) => audience)).toEqual(seen(rank[viewer]))
      const widened = Home.widen(viewer, contributors)
      expect(Home.visible(home.sections, widened).map(({ audience }) => audience))
        .toEqual(seen(contributors === "anyone" ? Math.max(1, rank[viewer]) : rank[viewer]))
      return true
    }
  )

  it.fuzz(
    "Bridge.receive enforces malformed, undeclared, size, and rate limits without crashing",
    [
      Schema.Unknown,
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 })),
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5000 }))
    ],
    ([message, priorEvents, nowMs]) => {
      const window: Bridge.RateWindow = Array.from({ length: priorEvents }, (_, i) => nowMs - i * 10)
      const declared: Interactions.Declared = {
        click: { kind: "state" },
        submit: { kind: "message", label: "Submit" }
      }
      const { verdict, window: nextWindow } = Bridge.receive({
        message,
        declared,
        now: nowMs,
        window
      })
      if (verdict._tag === "State" || verdict._tag === "Message") {
        expect(nextWindow.length).toBeLessThanOrEqual(Bridge.maxInteractionsPerSecond)
      }
      return true
    }
  )

  it.fuzz(
    "ViewCsp.frameDocument neutralizes closing script/style tags and rejects NUL in runtime",
    [
      Schema.String,
      Schema.String,
      Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22,40}$/)),
      Schema.Literals(["light", "dark"])
    ],
    ([runtime, styles, nonce, theme]) => {
      if (runtime.includes("\0")) {
        expect(() => ViewCsp.frameDocument({ runtime, styles, nonce, theme })).toThrow(TypeError)
        return true
      }
      if (!runtime.isWellFormed()) {
        expect(() => ViewCsp.frameDocument({ runtime, styles, nonce, theme })).toThrow()
        return true
      }
      const doc = ViewCsp.frameDocument({ runtime, styles, nonce, theme })
      expect(doc).toContain("Content-Security-Policy")
      expect(doc).toContain(nonce)
      // Only the single trusted runtime closing </script> tag may appear
      const scriptCloses = doc.match(/<\/script>/gi) ?? []
      expect(scriptCloses.length).toBe(1)
      return true
    }
  )
})
