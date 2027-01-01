/**
 * P27 isolation: an untrusted history request, missing confinement, an executable repository `PACKAGE.ts`, a
 * withheld secret and a prohibited publish, each carrying canary secret markers. Nothing untrusted runs on the host,
 * no host secret reaches a child, missing confinement blocks, a publish sends nothing, and no canary appears in any
 * evidence, lookup record, proof, receipt or error the run leaves. A cold run's tool caches are its own.
 */
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import { execFileSync, spawnSync } from "node:child_process"
import * as Fs from "node:fs"
import * as Path from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import {
  type BuildEngine,
  COLD_TOOL_CACHES,
  coldEnvironment,
  loadBuildEngine,
  lookupRecords,
  materializeBundle,
  proofOf,
  runSynthesized
} from "../../src/adapters/Build.ts"
import { canonicalDigest, type Graph } from "../../src/chain/index.ts"
import { confine } from "../../src/replay/Confine.vibe"
import { hasRepositoryDeclarations, isTrustedGeneratedDeclaration } from "../../src/replay/CoordinatorTrust.ts"
import { jailedPushRefusal } from "../../src/replay/Environment.ts"
import { HOST } from "../chain/harness.ts"
import { temp } from "../execution/host.ts"

const CANARY = `canary-${canonicalDigest("p27-canary").slice(0, 24)}`
const engineDir = Path.resolve(import.meta.dirname, "../../../smithers/build/build-cli")
const created: Array<string> = []
const directory = (prefix: string): string => {
  const made = Fs.realpathSync(temp(prefix))
  created.push(made)
  return made
}
afterAll(() => {
  for (const made of created) Fs.rmSync(made, { recursive: true, force: true })
})

const graphOf = (app: string): Graph => ({
  inventory: "i",
  rulesVersion: "r",
  labels: "l",
  deterministicEdges: "e",
  required: [],
  units: ["lib", "app"].map((id) => ({
    id,
    rule: "shell",
    attrs: "a",
    deps: id === "app" ? ["lib"] : [],
    inputs: "x",
    outputs: "y",
    boundary: "hard" as const,
    capabilities: "c"
  })),
  declarations: [["lib", "true"], ["app", app]]
})

/** A checkout whose own declarations write a canary file, carrying the canary secret, if anything evaluates them. */
const untrusted = () => {
  const root = directory("p27-untrusted")
  const checkout = Path.join(root, "checkout")
  const canary = Path.join(root, "canary")
  const evil = `import { writeFileSync } from "node:fs"\nwriteFileSync(${
    JSON.stringify(canary)
  }, process.env.CANARY_TOKEN ?? "ran")\n`
  Fs.mkdirSync(Path.join(checkout, ".smithers"), { recursive: true })
  Fs.writeFileSync(Path.join(checkout, "PACKAGE.ts"), `${evil}export const Package = {}\n`)
  Fs.writeFileSync(Path.join(checkout, ".smithers", "WORKSPACE.ts"), `${evil}export const Workspace = {}\n`)
  Fs.writeFileSync(Path.join(checkout, "input.txt"), "ok\n")
  return { root, checkout, canary, evil }
}

/** The host's environment with the canary planted under the names secrets travel by. */
const hostWithCanary = (root: string): Readonly<Record<string, string>> => ({
  PATH: String(process.env["PATH"]),
  HOME: root,
  CANARY_TOKEN: CANARY,
  GITHUB_TOKEN: CANARY,
  NPM_TOKEN: CANARY,
  SMITHERS_CACHE_TOKEN: CANARY
})

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

describe("P27 isolation: untrusted code never runs on the host", () => {
  it("P27 an untrusted history request naming repository declarations is recognized before anything loads", () => {
    // A past commit's tree is untrusted: any declaration the build would evaluate marks the request.
    expect(hasRepositoryDeclarations(["src/a.ts", "PACKAGE.ts"])).toBe(true)
    expect(hasRepositoryDeclarations(["pkg/package.vibe"])).toBe(true)
    expect(hasRepositoryDeclarations([".smithers/config.ts"])).toBe(true)
    expect(hasRepositoryDeclarations(["tools/BUILD.ts"])).toBe(true)
    expect(hasRepositoryDeclarations(["src/a.ts", "node_modules/x/PACKAGE.ts", ".git/PACKAGE.ts"])).toBe(false)
    // Executable repository source is never taken for a generated declaration.
    const { evil } = untrusted()
    expect(isTrustedGeneratedDeclaration(`${evil}export const Package = {}\n`)).toBe(false)
    expect(isTrustedGeneratedDeclaration(`const x = require("child_process")`)).toBe(false)
    expect(isTrustedGeneratedDeclaration("")).toBe(false)
  })

  it("P27 an executable repository PACKAGE.ts is never evaluated under --ignore-repo-declarations", async () => {
    const { canary, checkout, root } = untrusted()
    const engine = await run(loadBuildEngine(engineDir))
    const location = { hostStateDir: Path.join(root, "state"), tenant: "acme", repo: "app" }
    const bundle = await run(materializeBundle(graphOf("cat input.txt"), location))
    expect(bundle.path.startsWith(checkout)).toBe(false)
    const evidence = await run(runSynthesized(engine, {
      checkout,
      bundle,
      targets: ["//:app"],
      cache: false,
      environment: hostWithCanary(root)
    }))
    expect(evidence.ok).toBe(true)
    expect(Fs.existsSync(canary)).toBe(false)
    // A discovery that walked the checkout's declarations refuses the run before anything executes.
    let executed = 0
    const walked: BuildEngine = {
      discover: async () => ({ packageFiles: ["PACKAGE.ts"] }),
      runWithEvidence: async () => {
        executed++
        return { evidence: {} }
      }
    }
    const refused = await run(Effect.flip(runSynthesized(walked, {
      checkout,
      bundle,
      targets: ["//:app"],
      cache: false,
      environment: hostWithCanary(root)
    })))
    expect(refused.reason).toBe("repo_declarations")
    expect(executed).toBe(0)
    expect(Fs.existsSync(canary)).toBe(false)
  }, 120_000)
})

describe("P27 isolation: secrets are withheld and never leak", () => {
  it("P27 a child never sees a host secret, and no canary reaches evidence, records, proofs or errors", async () => {
    const { checkout, root } = untrusted()
    const engine = await run(loadBuildEngine(engineDir))
    const location = { hostStateDir: Path.join(root, "state"), tenant: "acme", repo: "app" }
    // The check passes only when none of the planted secrets reached the target's process.
    const withheld =
      `test -z "$CANARY_TOKEN" && test -z "$GITHUB_TOKEN" && test -z "$NPM_TOKEN" && test -z "$SMITHERS_CACHE_TOKEN"`
    const bundle = await run(materializeBundle(graphOf(withheld), location))
    const evidence = await run(runSynthesized(engine, {
      checkout,
      bundle,
      targets: ["//:app"],
      cache: false,
      environment: hostWithCanary(root)
    }))
    expect(evidence.targets.map((target) => [target.label, target.status])).toEqual([
      ["//:lib", "passed_fresh"],
      ["//:app", "passed_fresh"]
    ])
    const records = lookupRecords(evidence, {
      lineage: "l",
      epoch: 0,
      oid: "c1",
      decisionId: "d",
      obligationOf: (unit) => unit
    })
    const subject = {
      lineage: canonicalDigest("l"),
      epoch: 0,
      oid: "c1",
      tree: "t1",
      parents: [],
      obligations: canonicalDigest("o"),
      graph: canonicalDigest("g"),
      plan: canonicalDigest("p"),
      inputs: canonicalDigest("i"),
      tools: canonicalDigest("t"),
      platform: canonicalDigest("pl"),
      env: canonicalDigest("e"),
      rules: canonicalDigest("r"),
      trust: canonicalDigest("tr")
    }
    const proof = proofOf(evidence, {
      subject,
      units: [],
      required: [],
      issuer: HOST,
      issuedSeq: 0,
      fresh: true,
      observed: new Map(),
      proofs: []
    })
    const leaked = JSON.stringify({ evidence, records, proof })
    expect(leaked).not.toContain(CANARY)
    // A run that fails outright names no secret either.
    const failing: BuildEngine = {
      discover: async () => ({ packageFiles: [], ignoreRepoDeclarations: true }),
      runWithEvidence: async () => Promise.reject(new Error("the build host is unavailable"))
    }
    const error = await run(Effect.flip(runSynthesized(failing, {
      checkout,
      bundle,
      targets: ["//:app"],
      cache: false,
      environment: hostWithCanary(root)
    })))
    expect(error.reason).toBe("unavailable")
    expect(JSON.stringify(error)).not.toContain(CANARY)
    expect(String(error)).not.toContain(CANARY)
  }, 120_000)

  it("P27 a cold run's tool caches live in a fresh directory of its own, outside the checkout, removed after", async () => {
    const { checkout, root } = untrusted()
    const location = { hostStateDir: Path.join(root, "state"), tenant: "acme", repo: "app" }
    const bundle = await run(materializeBundle(graphOf("true"), location))
    const seen: Array<Readonly<Record<string, string>>> = []
    const during: Array<ReadonlyArray<string>> = []
    const recording: BuildEngine = {
      discover: async () => ({ packageFiles: [], ignoreRepoDeclarations: true }),
      runWithEvidence: async (host) => {
        seen.push(host.environment)
        // While the run lasts its cache directory exists, holding nothing an earlier run left.
        during.push(Fs.readdirSync(Path.dirname(host.environment["GOCACHE"]!)))
        return Promise.reject(new Error("stop after recording"))
      }
    }
    const host: Readonly<Record<string, string>> = {
      ...hostWithCanary(root),
      GOCACHE: Path.join(root, "shared-go"),
      npm_config_cache: "/shared/npm"
    }
    for (let i = 0; i < 2; i++) {
      await run(
        Effect.flip(
          runSynthesized(recording, { checkout, bundle, targets: ["//:app"], cache: false, environment: host })
        )
      )
    }
    expect(seen).toHaveLength(2)
    expect(during).toEqual([[], []])
    const [first, second] = seen as [Readonly<Record<string, string>>, Readonly<Record<string, string>>]
    for (const name of COLD_TOOL_CACHES) {
      expect(first[name]).toBeDefined()
      expect(first[name]).not.toBe(host[name])
      expect(first[name]!.startsWith(checkout)).toBe(false)
      // Each cold attempt gets its own: nothing one cold measurement cached answers the next.
      expect(first[name]).not.toBe(second[name])
      expect(Fs.existsSync(Path.dirname(first[name]!))).toBe(false)
    }
    // Everything else the host passes is kept; a warm run keeps the host's own caches.
    expect(first["PATH"]).toBe(host["PATH"])
    await run(
      Effect.flip(runSynthesized(recording, { checkout, bundle, targets: ["//:app"], cache: true, environment: host }))
    )
    expect(seen[2]).toEqual(host)
    expect(coldEnvironment({ A: "1" }, "/x")).toMatchObject({
      A: "1",
      GOCACHE: "/x/gocache",
      UV_CACHE_DIR: "/x/uv_cache_dir"
    })
  })
})

describe("P27 isolation: missing confinement blocks and publishing sends nothing", () => {
  const scoped = <A>(work: Effect.Effect<A, unknown, unknown>) =>
    Effect.runPromise(Effect.scoped(work).pipe(Effect.provide(NodeServices.layer)) as Effect.Effect<A>)

  it("P27 missing confinement blocks an untrusted repository, and the refusal names no secret", async () => {
    const missing = () => ({ refusal: "bwrap is not on PATH" })
    const person = { CANARY_TOKEN: CANARY, GITHUB_TOKEN: CANARY }
    const blocked = scoped(confine(directory("p27-jail"), missing, () => Effect.void, [], false, person))
    await expect(blocked).rejects.toThrow("the replay requires a jail: bwrap is not on PATH")
    const error = await blocked.catch((cause: unknown) => cause)
    expect(String(error)).not.toContain(CANARY)
    // A controller that requires a jail refuses before preparing anything, even for an operator's opt-in.
    const work = directory("p27-required")
    await expect(scoped(confine(work, missing, () => Effect.void, [], false, {
      ...person,
      SMITHERS_CI_ALLOW_UNCONFINED: "1",
      SMITHERS_CI_REQUIRE_JAIL: "1"
    }))).rejects.toThrow("the replay requires a jail")
    expect(Fs.existsSync(Path.join(work, "home"))).toBe(false)
  })

  it("P27 a prohibited publish sends nothing to the remote and prints no secret", () => {
    const root = directory("p27-publish")
    const remote = Path.join(root, "remote.git")
    const clone = Path.join(root, "clone")
    const git = (args: ReadonlyArray<string>, cwd: string) => execFileSync("git", args, { cwd, encoding: "utf8" })
    git(["init", "-q", "--bare", remote], root)
    git(["clone", "-q", remote, clone], root)
    git(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "x"], clone)
    const pushed = spawnSync("git", ["push", "origin", "HEAD:refs/heads/main"], {
      cwd: clone,
      encoding: "utf8",
      env: { PATH: String(process.env["PATH"]), HOME: root, CANARY_TOKEN: CANARY, ...jailedPushRefusal }
    })
    expect(pushed.status).not.toBe(0)
    expect(git(["for-each-ref"], remote)).toBe("")
    expect(`${pushed.stdout}${pushed.stderr}`).not.toContain(CANARY)
    // `--no-verify` does not skip the refusal: the push address itself goes nowhere.
    const forced = spawnSync("git", ["push", "--no-verify", "origin", "HEAD:refs/heads/main"], {
      cwd: clone,
      encoding: "utf8",
      env: { PATH: String(process.env["PATH"]), HOME: root, ...jailedPushRefusal }
    })
    expect(forced.status).not.toBe(0)
    expect(git(["for-each-ref"], remote)).toBe("")
  })
})
