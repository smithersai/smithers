/**
 * A deterministic local host for the interpreters: the real SQLite journal,
 * real Git repositories, and observation and runner ports that answer from a
 * fixed world (the chain harness) through the reducer's own admission checks.
 */

import { WebCrypto } from "@smthrs/crypto"
import { FlowEngine } from "@smthrs/engine"
import { Flow } from "@smthrs/flow"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { execFileSync } from "node:child_process"
import * as Fs from "node:fs"
import * as Os from "node:os"
import * as Path from "node:path"
import { openState, type StateStore } from "../../src/adapters/State.ts"
import {
  answer,
  type Commit,
  type Inspection,
  lineageOf,
  type LineInit,
  type Proof,
  type Result,
  type State,
  subjectAt,
  subjectDigest
} from "../../src/chain/index.ts"
import {
  Journal,
  Observation,
  ObservationError,
  type ObservationShape,
  Runner,
  RunnerError,
  type RunnerShape
} from "../../src/ports/index.ts"
import { analysisOf, everything, HOST, inspectionOf, proofFor, redRows, type World } from "../chain/harness.ts"

export const temp = (prefix: string): string => Fs.mkdtempSync(Path.join(Os.tmpdir(), `${prefix}-`))

export const store = (directory = temp("l1")): StateStore => Effect.runSync(openState(directory))

export const lineInit = (tenant = "acme", repo = "repo"): LineInit => ({
  tenant,
  repo,
  line: "main",
  issuers: [everything]
})

export const lineageFor = (init: LineInit): string => lineageOf(init.tenant, init.repo, init.line)

/** Observation answering every tree from the world; `tamper` rewrites a reply (stale keys, other issuers). */
export const observation = (
  world: World,
  commits: () => ReadonlyArray<Commit>,
  tamper: (reply: ReturnType<typeof answer>) => ReturnType<typeof answer> = (reply) => reply,
  inspectionFor: (commit: Commit) => Inspection = (commit) => inspectionOf(world, commit)
): ObservationShape => {
  let last: Commit | undefined
  // A tree the world was not told about (a rebuilt commit) inspects like any other.
  const byTree = (tree: string): Commit =>
    commits().find((commit) => commit.tree === tree) ?? { oid: tree, tree, parents: [], order: 0, diff: null }
  return {
    inspect: (key, demand) =>
      Effect.sync(() => {
        last = byTree(demand.tree)
        return tamper(answer(key, demand.tree, HOST, inspectionFor(last)))
      }),
    analyze: (key, demand) =>
      Effect.sync(() =>
        tamper(answer(key, demand.graph, HOST, analysisOf(world, last!, inspectionOf(world, last!).units)))
      ),
    proposeTools: (key) => Effect.fail(new ObservationError({ reason: "unsupported", key }))
  }
}

/** Which original commits a probe's tree applies, by the role the reducer awaits. */
const appliedFor = (state: State, oid: string): ReadonlySet<string> => {
  const incident = state.incident!
  const awaiting = incident.awaiting!
  const oids = state.spine.map((entry) => entry.oid)
  const upTo = (target: string) => oids.slice(0, oids.indexOf(target) + 1)
  const suspect = incident.candidate === null ? null : incident.spine[incident.candidate]!
  if (awaiting.role === "minus_suspect") return new Set(upTo(oid).filter((candidate) => candidate !== suspect))
  if (awaiting.role === "suspect_only") return new Set([...upTo(incident.spine[0]!), suspect!])
  return new Set(upTo(oid))
}

/** A runner over the journal: proofs from the line's own authority, probes from a fault model of applied commits. */
export const runner = (
  db: StateStore,
  lineage: string,
  fault: (applied: ReadonlySet<string>) => string | null,
  override?: (role: string, count: number) => "pass" | "fail" | "infra" | "flaky" | undefined
): RunnerShape & { readonly probes: Array<string> } => {
  const probes: Array<string> = []
  const load = (key: string) =>
    Effect.flatMap(
      Effect.orElseSucceed(db.journal.load(lineage), () => null),
      (state) => state === null ? Effect.fail(new RunnerError({ reason: "lost", key })) : Effect.succeed(state)
    )
  return {
    probes,
    measure: (key, demand) =>
      Effect.gen(function*() {
        const state = yield* load(key)
        const entry = state.spine.find((candidate) => subjectDigest(subjectAt(state, candidate)) === demand.subject)
        if (entry === undefined) return yield* new RunnerError({ reason: "lost", key })
        const applied = new Set(state.spine.slice(0, state.spine.indexOf(entry) + 1).map((e) => e.oid))
        const red = fault(applied)
        const proof: Proof = proofFor(
          state,
          entry.oid,
          red === null ? (rows: Array<Result>) => rows : redRows([entry.units[0]!.id], red)
        )
        return answer(key, demand.subject, HOST, proof)
      }),
    probe: (key, demand) =>
      Effect.gen(function*() {
        const state = yield* load(key)
        const role = state.incident!.awaiting!.role
        probes.push(`${role}:${demand.oid}`)
        const forced = override?.(role, probes.length)
        if (forced !== undefined) {
          return answer(key, demand.bracket, HOST, { outcome: forced, fingerprint: forced === "fail" ? "fp" : null })
        }
        const red = fault(appliedFor(state, demand.oid))
        return answer(key, demand.bracket, HOST, {
          outcome: red === null ? "pass" : "fail",
          fingerprint: red
        })
      })
  }
}

/** The flow engine, in memory, with derived execution ids. */
export const engine = Layer.mergeAll(FlowEngine.layerMemory, WebCrypto.layer)

export const withFlows = <A, E, R>(
  flows: Layer.Layer<R, never, never>,
  program: Effect.Effect<A, E, R>
): Effect.Effect<A, E> =>
  Effect.provide(program, Layer.mergeAll(flows, Flow.layerExecutionIds(Flow.derived))) as Effect.Effect<A, E>

export const ports = (
  db: StateStore,
  extra: {
    readonly observation?: ObservationShape
    readonly runner?: RunnerShape
  }
) =>
  Layer.mergeAll(
    Layer.succeed(Journal, db.journal),
    ...(extra.observation === undefined ? [] : [Layer.succeed(Observation, extra.observation)]),
    ...(extra.runner === undefined ? [] : [Layer.succeed(Runner, extra.runner)])
  )

/** A real repository of `count` commits on `main`, each adding one file; answers the commits as Layer 1 records. */
export const repository = (
  directory: string,
  count: number,
  fileOf: (i: number) => string = (i) => `f${i}.txt`
): ReadonlyArray<Commit> => {
  const sh = (...args: Array<string>) =>
    execFileSync("git", args, {
      cwd: directory,
      env: {
        PATH: String(process.env["PATH"]),
        HOME: directory,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Ada",
        GIT_AUTHOR_EMAIL: "ada@example.invalid",
        GIT_COMMITTER_NAME: "Ada",
        GIT_COMMITTER_EMAIL: "ada@example.invalid",
        GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
        GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z"
      },
      encoding: "utf8"
    }).trim()
  Fs.mkdirSync(directory, { recursive: true })
  sh("init", "-q", "-b", "main")
  const commits: Array<Commit> = []
  for (let i = 0; i < count; i++) {
    Fs.writeFileSync(Path.join(directory, fileOf(i)), `${i}\n`)
    sh("add", ".")
    sh("commit", "-q", "-m", `c${i}`)
    const [oid, tree, ...parents] = sh("log", "-1", "--format=%H %T %P").split(" ").filter((part) => part.length > 0)
    commits.push({ oid: oid!, tree: tree!, parents, order: i, diff: `d${i}` })
  }
  return commits
}

export const gitIn = (directory: string, ...args: Array<string>): string =>
  execFileSync("git", args, {
    cwd: directory,
    env: {
      PATH: String(process.env["PATH"]),
      HOME: directory,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Ada",
      GIT_AUTHOR_EMAIL: "ada@example.invalid",
      GIT_COMMITTER_NAME: "Ada",
      GIT_COMMITTER_EMAIL: "ada@example.invalid"
    },
    encoding: "utf8"
  }).trim()
