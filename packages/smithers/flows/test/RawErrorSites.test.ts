/**
 * No new raw-text failure sites in the flow engine's packages (#2813).
 *
 * A caller of the public API classifies a failure by its tag: a
 * `Schema.TaggedError`, a `PlatformError`, or another tagged value. A plain
 * `new Error("...")`, a bare string handed to `Effect.fail` or `Effect.die`,
 * or a thrown string carries no tag, so it reaches a caller as an unknown
 * failure. Every such site under a package's `src` is counted here per file,
 * with why it is not a public failure; a new site, or a file that drops one
 * without lowering its count, fails. Add a tagged error instead of raising a
 * count.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { describe, expect, it } from "vitest"

const root = join(import.meta.dirname, "..")

// `throw` stays on one line: JavaScript allows no line break before the thrown value.
const raw = /new Error\(|Effect\.(?:fail|die)\(\s*["'`]|throw[^\S\r\n]+["'`]/

/**
 * Counts raw sites, not lines, over the whole text: a formatter breaks a long
 * call after its opening parenthesis, which puts the message on the next line.
 */
const countRawSites = (source: string): number => [...source.matchAll(new RegExp(raw, "g"))].length

const wrappedCause = "the Error is the `cause` of a tagged failure; only the tag and its own fields reach a caller"
const missingDispatch = "Effect.die when the runtime supplies no dispatch identity: a host wiring defect"
const invariantDefect = "Effect.die on a broken internal invariant: a defect (a bug), never a typed failure"
const testSupport = "published test support: its failure fails the caller's test"

/** Reviewed files, with the number of raw sites each keeps and why. */
const reviewed: ReadonlyArray<readonly [file: string, count: number, why: string]> = [
  ["database/src/postgres/PostgresDatabase.ts", 1, wrappedCause],
  ["database/src/TestSchemas.ts", 2, testSupport],
  ["database/src/test/TestDatabase.ts", 1, testSupport],
  ["engine-store/src/PlanScheduler.ts", 1, invariantDefect],
  ["engine-store/src/StepBoundary.ts", 3, wrappedCause],
  ["engine-store/src/internal/ActionPersistence.ts", 1, invariantDefect],
  ["engine-store/src/internal/ExecutionSnapshotRead.ts", 1, wrappedCause],
  ["engine-store/src/internal/RunDriver.ts", 1, invariantDefect],
  ["engine/src/FlowEngine/Placed.ts", 1, invariantDefect],
  ["engine/src/PlacedAction.ts", 1, invariantDefect],
  [
    "flow/src/Fault.ts",
    1,
    "a conflicting Fault registration while modules load; a programming error, never at run time"
  ],
  ["flow/src/Flow/internal.ts", 1, "a comment naming the throw payloadSchema.make performs"],
  ["flow/src/Sleep.ts", 1, missingDispatch],
  ["flow/src/internal/DeclarationSite.ts", 1, "captures a stack to locate a declaration; never thrown"],
  ["journal/src/RedactedLogger.ts", 1, "an empty Error clone that receives redacted fields; never thrown"],
  ["kernel/src/test/HostContract.ts", 1, testSupport],
  ["platform-browser/src/BrowserSqlite.ts", 1, wrappedCause],
  [
    "platform-cloudflare/src/DoSqliteShard.ts",
    1,
    "refuses to create a new unnamed shard during initialization; a caller defect (legacy unnamed shards stay readable)"
  ],
  [
    "platform-node/src/EgressHttpClient.ts",
    1,
    "a refused dispatch, which Undici rejects and the Effect HTTP client reports as a tagged TransportError"
  ],
  ["platform-node/src/OwnerPrivate.ts", 1, wrappedCause],
  [
    "platform-node/src/ProcessConfinement.ts",
    8,
    "validation throws immediately wrapped by Effect.try into a typed PlatformError"
  ],
  [
    "platform-node/src/ProcessSandbox.ts",
    5,
    "pure renderers reject a mismatched mechanism or an unrenderable loopback plan, programmer errors; " +
    "hiddenEntries refuses an unlistable directory, which ProcessConfinement wraps in a typed PermissionDenied"
  ],
  ["platform-node/src/SandboxedFlow.ts", 1, missingDispatch],
  ["platform-node/src/ScopedProcess.ts", 1, wrappedCause],
  ["platform-node/src/TestNodeRuntime.ts", 1, testSupport],
  ["platform-node/src/internal/DestinationBrokerRoot.ts", 1, wrappedCause],
  [
    "platform-node/src/internal/SandboxedFlowGuest.ts",
    1,
    "guest bundle started without its paths; a host programming error reported by the guest's exit"
  ],
  [
    "sandbox/src/MicrosandboxSandbox/make.ts",
    1,
    "replacement-network refusal immediately wrapped by attempt into a typed ProviderError"
  ],
  ["step-cache/src/RemoteCacheStore.ts", 1, "unreachable namespace escape (KeyDigest excludes separators); a defect"],
  ["sync/src/test/TestSocket.ts", 1, testSupport]
]

const packages = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== "node_modules" && entry.name !== "test")
  .map((entry) => entry.name)

const sources = (directory: string): ReadonlyArray<string> => {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return []
  }
  return entries.flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(?:tsx?|vibex?)$/.test(entry.name) && !/\.test\.(?:tsx?|vibex?)$/.test(entry.name) ? [path] : []
  })
}

const scanned = [join(root, "src"), ...packages.map((name) => join(root, name, "src"))].flatMap(sources)

const counts = new Map<string, number>()
for (const path of scanned) {
  const sites = countRawSites(readFileSync(path, "utf8"))
  if (sites > 0) counts.set(relative(root, path).split(sep).join("/"), sites)
}

describe("raw failure sites in the flow engine's packages", () => {
  it("match the reviewed count in every file", () => {
    const expected = Object.fromEntries(reviewed.map(([file, count]) => [file, count]))
    expect(Object.fromEntries([...counts].sort(([a], [b]) => a.localeCompare(b)))).toEqual(
      Object.fromEntries(Object.entries(expected).sort(([a], [b]) => a.localeCompare(b)))
    )
  })

  it("lists each reviewed file once, with at least one site", () => {
    expect(new Set(reviewed.map(([file]) => file)).size).toBe(reviewed.length)
    expect(reviewed.filter(([, count]) => count < 1)).toEqual([])
  })

  it("scans every package's src", () => {
    expect(packages).toEqual(expect.arrayContaining(["database", "engine-store", "flow", "platform-node", "sync"]))
    expect(scanned.map((path) => relative(root, path).split(sep).join("/"))).toEqual(
      expect.arrayContaining([
        "database/src/internal/PostgresSelection.ts",
        "src/Runtime.ts",
        "platform-node/src/SandboxedFlow.ts",
        "engine/src/StepTrace.vibe"
      ])
    )
  })

  it("detects each raw shape", () => {
    expect(raw.test(`throw new Error("x")`)).toBe(true)
    expect(raw.test(`Effect.fail("x")`)).toBe(true)
    expect(raw.test("Effect.die(`x`)")).toBe(true)
    expect(raw.test(`throw "x"`)).toBe(true)
    expect(raw.test(`throw new UnsupportedDatabase({ code: "postgres_url_invalid", message: "x" })`)).toBe(false)
    expect(raw.test(`throw PlatformError.badArgument({ module: "m", method: "f" })`)).toBe(false)
  })

  it("counts each site, including a call broken across lines", () => {
    expect(countRawSites(`Effect.fail(\n  "x"\n)`)).toBe(1)
    expect(countRawSites("Effect.die(\n  `x`\n)")).toBe(1)
    expect(countRawSites(`const a = Effect.fail("x"), b = Effect.die("y")`)).toBe(2)
    expect(countRawSites(`Effect.fail(\n  new Tagged({ message: "x" })\n)`)).toBe(0)
  })
})
