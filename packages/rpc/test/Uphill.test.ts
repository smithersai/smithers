import { describe, expect, test } from "vitest"
import { Uphill } from "../src/index.ts"

const sampleReport = {
  categories: [
    {
      name: "footprint",
      title: "Footprint",
      subject: null,
      description: null,
      score: 75,
      rounds: 1,
      metrics: [
        {
          name: "bundle-size",
          title: "Bundle size",
          description: "Keep the bundle small.",
          kind: "size",
          unit: "B",
          value: 6900,
          item: null,
          score: 75,
          target: 5000,
          default: 5000,
          note: null,
          better: "lower",
          weight: 1,
          rollup: null,
          items: []
        }
      ]
    },
    {
      name: "speed",
      title: "Speed",
      subject: null,
      description: null,
      score: 95,
      rounds: 5,
      metrics: [
        {
          name: "parse-time",
          title: "Parse time",
          description: null,
          kind: "time",
          unit: "ns",
          value: 440,
          item: null,
          score: 95,
          target: 500,
          default: 500,
          note: null,
          better: "lower",
          weight: 1,
          rollup: null,
          items: []
        }
      ]
    }
  ],
  opportunities: [
    {
      category: "footprint",
      subject: null,
      metric: "bundle-size",
      item: null,
      items: 1,
      value: 6900,
      target: 5000,
      gain: 15
    }
  ],
  changes: [
    {
      category: "footprint",
      subject: null,
      metric: "bundle-size",
      item: null,
      change: "worse",
      before: 6500,
      after: 6900
    }
  ],
  comparison: {
    reference: "main (ac66366)",
    scores: [
      { category: "footprint", subject: null, score: 80, error: null },
      { category: "speed", subject: null, score: 95, error: null }
    ],
    changes: [],
    timings: [
      {
        category: "speed",
        subject: null,
        metric: "parse-time",
        item: null,
        change: "within noise",
        before: 430,
        after: 440,
        pairs: 8,
        agree: 5
      }
    ]
  }
} as const

describe("Uphill wire contracts", () => {
  test("reads Lighthouse category IDs in bare and enveloped community reports", () => {
    const report = { categories: [{ id: "correctness", title: "Correctness", score: 58 }] }
    const provenance = { trust: "untrusted_contributor", gateEligible: false, cacheWriteAllowed: false, actor: "alice" }
    const wrapped = Uphill.decodeFeedBody({ report, commit: "abc", provenance })
    expect(wrapped?.report.categories[0]).toMatchObject({ name: "correctness", title: "Correctness", score: 58 })
    expect(wrapped?.provenance).toMatchObject(provenance)
    expect(Uphill.decodeFeedBody(report)?.report).toEqual(wrapped?.report)
    expect(
      Uphill.decodeFeedBody({ categories: [{ id: "correctness", name: "checks", title: "Checks" }] })
        ?.report.categories[0]?.name
    ).toBe("checks")
    expect(Uphill.decodeFeedBody({ categories: [{ id: 1, title: "Checks" }] })).toBeUndefined()
    expect(Uphill.decodeFeedBody({ categories: [{ id: "checks", name: 1, title: "Checks" }] })).toBeUndefined()
  })

  test("decodes a bare report.json via decodeFeedBody", () => {
    const decoded = Uphill.decodeFeedBody(sampleReport)
    expect(decoded).toBeDefined()
    expect(decoded?.report.categories).toHaveLength(2)
    expect(decoded?.report.opportunities[0]?.gain).toBe(15)
    expect(Uphill.overallScore(decoded!.report)).toBe(85)
  })

  test("decodes an enriched feed envelope with history and commit metadata", () => {
    const decoded = Uphill.decodeFeedBody({
      report: sampleReport,
      commit: "ac66366",
      branch: "main",
      updatedAt: "2026-11-26T18:00:00Z",
      history: [
        { commit: "1111111", overall: 78, scores: { footprint: 65, speed: 91 } },
        { commit: "ac66366", overall: 85, scores: { footprint: 75, speed: 95 } }
      ],
      rules: "# Uphill rules"
    })
    expect(decoded?.commit).toBe("ac66366")
    expect(decoded?.history).toHaveLength(2)
    expect(decoded?.rules).toBe("# Uphill rules")
  })

  describe("a bad value beside a good report", () => {
    const envelope = {
      report: sampleReport,
      commit: "ac66366",
      provenance: { trust: "trusted_maintainer", gateEligible: true, cacheWriteAllowed: true, actor: "will" }
    }

    test("loses only the history points that don't decode", () => {
      const good = { commit: "1111111", overall: 78, scores: { footprint: 65 } }
      const decoded = Uphill.decodeFeedBody({
        ...envelope,
        history: [good, { overall: 80 }, null, { commit: "2222222", scores: { footprint: "high" } }]
      })
      expect(decoded?.history.map(({ commit }) => commit)).toEqual(["1111111"])
      expect(Uphill.overallScore(decoded!.report)).toBe(85)
    })

    test.each([["an object", { "0": {} }], ["text", "none"], ["null", null]])(
      "reads a history that is %s as no history",
      (_name, history) => {
        const decoded = Uphill.decodeFeedBody({ ...envelope, history })
        expect(decoded?.history).toEqual([])
        expect(decoded?.commit).toBe("ac66366")
      }
    )

    test("drops an artifact link that isn't http(s), and keeps who ran the report", () => {
      const withLink = (objectUrl: unknown) =>
        Uphill.decodeFeedBody({ ...envelope, provenance: { ...envelope.provenance, objectUrl } })?.provenance
      const url = "https://smithers.sh/objects/report.json"
      expect(withLink(url)?.objectUrl).toBe(url)
      for (const bad of ["javascript:alert(1)", "data:text/html,x", "/objects/report.json", 7]) {
        expect(withLink(bad)).toEqual({
          trust: "trusted_maintainer",
          gateEligible: true,
          cacheWriteAllowed: true,
          runner: null,
          actor: "will",
          objectUrl: null,
          sha256: null
        })
      }
      expect(Uphill.ProvenanceSchema.safeParse({ ...envelope.provenance, objectUrl: "javascript:alert(1)" }).success)
        .toBe(false)
    })

    // A reader takes a report with no provenance for a trusted run, so an unknown trust can't be dropped.
    test("never turns an unknown trust into no provenance", () => {
      const body = { ...envelope, provenance: { ...envelope.provenance, trust: "self_declared" } }
      expect(Uphill.decodeFeedBody(body)).toBeUndefined()
      expect(Uphill.readFeedBody(body)).toEqual({ ok: false, paths: ["provenance.trust"] })
    })
  })

  describe("why a document can't be read", () => {
    const pathsOf = (body: unknown) => {
      const read = Uphill.readFeedBody(body)
      return read.ok ? [] : read.paths
    }

    test("names each wrong value by its path, in a bare report and in an envelope", () => {
      expect(pathsOf({ report: {} })).toEqual(["report.categories"])
      expect(pathsOf({ report: { categories: [{ name: "docs" }] } })).toEqual(["report.categories.0.title"])
      expect(pathsOf({ report: { categories: [{ id: "docs" }] } })).toEqual(["report.categories.0.title"])
      expect(pathsOf({ categories: [{ name: "docs", title: "Docs" }, { name: "speed", score: "fast" }] }))
        .toEqual(["categories.1.title", "categories.1.score"])
      expect(pathsOf({ report: sampleReport, commit: 7, rules: {} })).toEqual(["commit", "rules"])
      expect(pathsOf({ notes: [] })).toEqual(["categories"])
      for (const body of [null, "report", 7, []]) expect(pathsOf(body)).toEqual(["document"])
    })

    test("names a value once, and never quotes it", () => {
      const metric = { name: "keys", title: "Keys", kind: "count", items: [{ name: "a", value: "sk-live" }] }
      const paths = pathsOf({ report: { categories: [{ name: "docs", title: "Docs", metrics: [metric] }] } })
      expect(paths).toEqual(["report.categories.0.metrics.0.items.0.value"])
    })

    test("answers the envelope decodeFeedBody does when it can be read", () => {
      for (const body of [sampleReport, { report: sampleReport, commit: "ac66366", history: [{}] }]) {
        expect(Uphill.readFeedBody(body)).toEqual({ ok: true, envelope: Uphill.decodeFeedBody(body) })
      }
    })
  })

  test("returns undefined for non-uphill payloads", () => {
    expect(Uphill.decodeFeedBody(null)).toBeUndefined()
    expect(Uphill.decodeFeedBody({ notes: [] })).toBeUndefined()
  })

  test("classifies Lighthouse score bands accurately", () => {
    expect(Uphill.scoreBand(90)).toBe("good")
    expect(Uphill.scoreBand(100)).toBe("good")
    expect(Uphill.scoreBand(89)).toBe("warn")
    expect(Uphill.scoreBand(50)).toBe("warn")
    expect(Uphill.scoreBand(49)).toBe("poor")
    expect(Uphill.scoreBand(0)).toBe("poor")
    expect(Uphill.scoreBand(null)).toBe("none")
    expect(Uphill.scoreBand(undefined)).toBe("none")
    expect(Uphill.scoreBand(95, true)).toBe("failed")
  })

  test("formats sizes, durations, counts, and checks", () => {
    expect(Uphill.formatBytes(512)).toBe("512 B")
    expect(Uphill.formatBytes(6900)).toBe("6.9 kB")
    expect(Uphill.formatBytes(1_500_000)).toBe("1.5 MB")
    expect(Uphill.formatBytes(2_500_000_000)).toBe("2.5 GB")
    expect(Uphill.formatDurationNs(440)).toBe("440 ns")
    expect(Uphill.formatDurationNs(12_500)).toBe("12.5 µs")
    expect(Uphill.formatDurationNs(2_340_000)).toBe("2.34 ms")
    expect(Uphill.formatDurationNs(1_250_000_000)).toBe("1.25 s")
    expect(Uphill.formatMetricValue(true, "check")).toBe("pass")
    expect(Uphill.formatMetricValue(false, "check")).toBe("fail")
    expect(Uphill.formatMetricValue(0.85, "check")).toBe("85%")
    expect(Uphill.formatMetricValue(42, "count")).toBe("42")
    expect(Uphill.formatMetricValue(null, "count")).toBe("–")
  })

  test("returns null overallScore when no category is scored", () => {
    const report = Uphill.ReportSchema.parse({
      categories: [{ name: "broken", title: "Broken", score: null, error: { message: "exit 1" } }]
    })
    expect(Uphill.overallScore(report)).toBeNull()
  })
})

describe("Uphill formatting edge cases", () => {
  test("handles negative values, decimals, custom units, and non-finite inputs", () => {
    expect(Uphill.formatBytes(-1500)).toBe("-1.5 kB")
    expect(Uphill.formatDurationNs(-500)).toBe("-500 ns")
    expect(Uphill.formatMetricValue(2048, "size")).toBe("2 kB")
    expect(Uphill.formatMetricValue(1000, "count", "B")).toBe("1 kB")
    expect(Uphill.formatMetricValue(5000, "time")).toBe("5 µs")
    expect(Uphill.formatMetricValue(5000, "count", "ns")).toBe("5 µs")
    expect(Uphill.formatMetricValue(3.14159, "count")).toBe("3.14")
    expect(Uphill.formatMetricValue(42, "count", "ops/s")).toBe("42 ops/s")
    expect(Uphill.formatMetricValue(Number.NaN, "count")).toBe("–")
    expect(Uphill.formatMetricValue(undefined, "count")).toBe("–")
  })
})

describe("Uphill rounding", () => {
  test.each([
    [999.4, "999 B"],
    [999.5, "1 kB"],
    [999_949, "999.9 kB"],
    [999_950, "1 MB"],
    [-999_950, "-1 MB"],
    [999_994_999, "999.99 MB"],
    [999_995_000, "1 GB"],
    [1_500_000_000_000, "1500 GB"]
  ])("%d bytes is %s", (bytes, text) => {
    expect(Uphill.formatBytes(bytes)).toBe(text)
  })

  test.each([
    [999.5, "1 µs"],
    [999_950, "1 ms"],
    [999_995_000, "1 s"],
    [90_000_000_000, "90 s"]
  ])("%d nanoseconds is %s", (ns, text) => {
    expect(Uphill.formatDurationNs(ns)).toBe(text)
  })

  test("a check reads 100% only when it is complete", () => {
    const shown = (value: number) => Uphill.formatMetricValue(value, "check")
    expect([0.99, 0.995, 0.999999, 1].map(shown)).toEqual(["99%", "99%", "99%", "100%"])
    // Rounding every value down would show 56% and 28% here: 0.57 * 100 is 56.99999999999999.
    expect([0, 0.004, 0.29, 0.57, 0.855, 1.2].map(shown)).toEqual(["0%", "0%", "29%", "57%", "86%", "120%"])
  })
})

describe("Uphill feed index contracts", () => {
  test("classifies indexed document names and visibility-partitioned index names", () => {
    expect(Uphill.isUphillPreviewName("uphill/untrusted-roninjin10")).toBe(true)
    expect(Uphill.isUphillPreviewName("uphill/untrusted-")).toBe(false)
    expect(Uphill.isUphillPreviewName("uphill/untrusted-a/b")).toBe(false)
    expect(Uphill.isUphillPreviewName("uphill")).toBe(false)
    expect(Uphill.isUphillPreviewName("uphill/history")).toBe(false)

    expect(Uphill.isUphillIndexedName("uphill/untrusted-roninjin10")).toBe(true)
    expect(Uphill.isUphillIndexedName("uphill/history")).toBe(true)
    expect(Uphill.isUphillIndexedName("uphill")).toBe(false)
    expect(Uphill.isUphillIndexedName("lanes")).toBe(false)

    expect(Uphill.uphillIndexName("public")).toBe("uphill-index")
    expect(Uphill.uphillIndexName("maintainers")).toBe("uphill-index-maintainers")
    expect(Uphill.isUphillIndexName("uphill-index")).toBe(true)
    expect(Uphill.isUphillIndexName("uphill-index-maintainers")).toBe(true)
    expect(Uphill.isUphillIndexName("uphill")).toBe(false)
  })

  test("builds bounded, deduplicated feed indexes and returns null when empty", () => {
    expect(Uphill.buildFeedIndex([])).toBeNull()
    expect(Uphill.buildFeedIndex([{ name: "uphill", updatedAt: "2026-11-27T00:00:00Z" }])).toBeNull()

    const built = Uphill.buildFeedIndex([
      { name: "uphill/untrusted-roninjin10", updatedAt: "2026-11-27T02:00:00Z" },
      { name: "uphill/untrusted-roninjin10", updatedAt: "2026-11-27T01:00:00Z" },
      { name: "uphill/history", updatedAt: "2026-11-27T01:30:00Z" },
      { name: "uphill/history", updatedAt: "2026-11-27T01:00:00Z" },
      { name: "uphill", updatedAt: "2026-11-27T00:00:00Z" }
    ])
    expect(built).toEqual({
      version: 1,
      previews: [{ name: "uphill/untrusted-roninjin10", updatedAt: "2026-11-27T02:00:00Z" }],
      history: { name: "uphill/history", updatedAt: "2026-11-27T01:30:00Z" }
    })

    const many = Array.from({ length: Uphill.MAX_UPHILL_INDEX_PREVIEWS + 5 }, (_, i) => ({
      name: `uphill/untrusted-user${i}`,
      updatedAt: "2026-11-27T00:00:00Z"
    }))
    expect(Uphill.buildFeedIndex(many)?.previews).toHaveLength(Uphill.MAX_UPHILL_INDEX_PREVIEWS)
  })

  test("decodes valid feed indexes and strips unauthorized or duplicate references", () => {
    expect(Uphill.decodeFeedIndex(null)).toBeUndefined()
    expect(Uphill.decodeFeedIndex({ version: 2, previews: [] })).toBeUndefined()

    const decoded = Uphill.decodeFeedIndex({
      version: 1,
      previews: [
        { name: "uphill/untrusted-roninjin10", updatedAt: "2026-11-27T02:00:00Z" },
        { name: "uphill/untrusted-roninjin10", updatedAt: "2026-11-27T01:00:00Z" },
        { name: "secrets/prod", updatedAt: "2026-11-27T02:00:00Z" },
        { name: "uphill/untrusted-alice" }
      ],
      history: { name: "uphill/history", updatedAt: "2026-11-27T01:00:00Z" }
    })
    expect(decoded).toEqual({
      version: 1,
      previews: [
        { name: "uphill/untrusted-roninjin10", updatedAt: "2026-11-27T02:00:00Z" },
        { name: "uphill/untrusted-alice", updatedAt: null }
      ],
      history: { name: "uphill/history", updatedAt: "2026-11-27T01:00:00Z" }
    })

    const wrongHistory = Uphill.decodeFeedIndex({
      version: 1,
      previews: [],
      history: { name: "transcript/lane-1", updatedAt: null }
    })
    expect(wrongHistory).toEqual({ version: 1, previews: [], history: null })

    const overflow = Uphill.decodeFeedIndex({
      version: 1,
      previews: Array.from({ length: Uphill.MAX_UPHILL_INDEX_PREVIEWS + 3 }, (_, i) => ({
        name: `uphill/untrusted-u${i}`,
        updatedAt: null
      }))
    })
    expect(overflow?.previews).toHaveLength(Uphill.MAX_UPHILL_INDEX_PREVIEWS)
  })
})
