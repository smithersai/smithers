/**
 * The work a local line's writes leave for the host: folding history and live commits through `DeriveFlow`,
 * verifying a revision with Smithers build, and reconciling an incident through `RepairFlow`. The latest unsafe head
 * is verified by the leapfrog verifier (`VerifyFlow`), which may promote it; any other named revision, and every
 * cold run, is measured by the audit flow, which never moves a head but opens an audit incident when a proved
 * revision fails. Each job reads and writes the line only through the Layer 1 journal and the Layer 2 store, so a
 * crash leaves the last committed step and the operation's last recorded state.
 *
 * A verification settles `done` only with a complete proof of the requested revision, signed with the line's key and,
 * when a cold run was asked, measurably cold: its evidence counted no cache read and no reuse, whatever was asked.
 * Anything else settles `failed` or `blocked` with the reason. A sync settles `done` only when every new commit was derived
 * and the line's cursor reached the checkout's tip.
 *
 * A local line follows the user's branch, which a repair never rewrites. After a repair drops a culprit the line's
 * tip is a private replay the branch does not hold; when the branch moves on, the line rejoins it: a sync incident
 * drops the line's own replays above the last commit both share (each one a replay of a commit the branch holds,
 * by the ref authority's persisted replay map) and moves the managed ref back under a fenced lease, and the branch's
 * commits after it are folded in order. A line whose tip the branch lost any other way stays blocked.
 *
 * @since 1.0.0
 */

import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { loadBuildEngine } from "../adapters/Build.ts"
import { commitInfo, firstParents, git, isolate, patchOf } from "../adapters/Git.ts"
import type { Commit, Proof as CoreProof, State } from "../chain/index.ts"
import { canonicalDigest, currentFor, denials, requiredOf, spineIndex, verify } from "../chain/index.ts"
import * as DeriveFlow from "../execution/DeriveFlow.ts"
import { applyEvent } from "../execution/Line.ts"
import * as RepairFlow from "../execution/RepairFlow.ts"
import * as VerifyFlow from "../execution/VerifyFlow.ts"
import { historyWindow } from "../factory/Attach.ts"
import { proofView } from "../factory/Projection.ts"
import type { RunnerShape } from "../ports/index.ts"
import { Journal, ManagedRefs, Observation, Runner, RunnerError } from "../ports/index.ts"
import { blockedChecks, NO_COMMITS } from "./Blockers.ts"
import {
  AuditFlow,
  engine,
  followUnsafe,
  gitDirOf,
  type JobContext,
  loadLedger,
  loadState,
  refAuthorityOf,
  runtimeOf,
  signingKeyOf,
  signingOf
} from "./LocalRuntime.ts"
import type { Measurement } from "./LocalStore.ts"
import type { Issue, Operation, Proof } from "./Wire.ts"

export type { JobContext } from "./LocalRuntime.ts"

/**
 * How a job reports progress to the line.
 *
 * @category models
 * @since 1.0.0
 */
export interface Progress {
  /** Record one derived revision and the sync counts after it. */
  readonly derived: (oid: string, done: number, total: number, boundary: string | null) => void
  /** Record the end of the operation. */
  readonly settle: (update: Partial<Pick<Operation, "state" | "issue" | "proof" | "oid" | "repair">>) => void
  /** Record a verified proof. */
  readonly verified: (proof: Proof) => void
  /** Record one measurement of a revision. */
  readonly measured: (measurement: Measurement) => void
  readonly blockers: (blockers: ReadonlyArray<Issue>) => void
}

/**
 * What one verification asks for: the revision (the unsafe head when `null`), whether it runs cold, and whether it
 * is a speculative check: one real measurement of the revision that never promotes, opens a repair or moves a head.
 *
 * @category models
 * @since 1.0.0
 */
export interface VerifyRequest {
  readonly run: number
  readonly oid: string | null
  readonly cold: boolean
  readonly speculative: boolean
}

const issue = (code: string, message: string, remedy: string): Issue => ({
  code,
  message: message.slice(0, 512),
  remedy
})

const blockersOf = (state: State, managed: string | null): ReadonlyArray<Issue> => {
  const tip = state.spine.at(-1)
  const out: Array<Issue> = []
  if (tip !== undefined && requiredOf(tip.obligations).length === 0) {
    out.push(issue("no_checks", "No checks found on the unsafe head.", "Add a test script or a GitHub workflow."))
  }
  // Every blocked required check of the unsafe head, each with the remedy for its kind.
  if (tip !== undefined) out.push(...blockedChecks(tip.obligations))
  if (managed !== null) {
    out.push(issue("managed_ref", `The managed head could not follow the line: ${managed}.`, "Reattach the line."))
  }
  return out
}

const repairIssue = (state: State): Issue =>
  issue(
    "repairing",
    `Incident ${state.incident!.id.slice(0, 12)} (${state.incident!.trigger}) is ${state.incident!.phase}.`,
    "Run smithers-ci repairs."
  )

type Folded =
  | { readonly ok: true; readonly tip: string; readonly held: boolean }
  | { readonly ok: false; readonly issue: Issue }
  | { readonly ok: "empty" }

// A rejoin never measures or probes: a sync incident only takes the lease, replaces and releases.
const noRunner: RunnerShape = {
  measure: (key) => Effect.fail(new RunnerError({ reason: "unavailable", key })),
  probe: (key) => Effect.fail(new RunnerError({ reason: "unavailable", key }))
}

/**
 * Rejoin a line whose tip the user's branch (`chain`) no longer holds because a repair replayed it: true once the
 * line's cursor is the last commit both share again.
 */
const rejoin = (context: JobContext, chain: ReadonlyArray<string>, state: State) =>
  Effect.gen(function*() {
    if (state.incident !== null || state.cursor === null) return false
    const refs = refAuthorityOf(context)
    const held = new Set(chain)
    const base = state.spine.findLastIndex((entry) => held.has(entry.oid))
    const above = state.spine.slice(base + 1)
    const sources = refs.replayed()
    // Only the line's own replays of commits the branch holds leave it; anything else is history rewritten.
    if (base < 0 || above.length === 0 || above.some((entry) => !held.has(sources.get(entry.oid) ?? ""))) {
      return false
    }
    // The lease is granted only over the managed ref at the line's tip: a ref that cannot follow opens no incident.
    if ((yield* followUnsafe(context, refs)) !== null) return false
    const anchor = state.spine[base]!.oid
    const layer = RepairFlow.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(
        engine,
        Layer.succeed(Journal, context.l1.journal),
        Layer.succeed(Runner, noRunner),
        Layer.succeed(ManagedRefs, refs),
        Layer.succeed(Observation, context.observation)
      ))
    )
    yield* Effect.provideService(
      applyEvent(state, {
        tag: "Diverged",
        base: anchor,
        proposed: state.cursor,
        predicate: canonicalDigest(["rejoin", anchor, chain.at(-1) ?? null]),
        trigger: "sync"
      }),
      Journal,
      context.l1.journal
    )
    const opened = yield* loadState(context)
    if (opened.incident === null) return false
    yield* RepairFlow.RepairFlow.execute({ line: context.init, issuer: context.issuer, incident: opened.incident.id })
      .pipe(Effect.provide(layer))
    const after = yield* loadState(context)
    return after.incident === null && after.cursor === anchor
  })

/** Fold every commit the line has not derived yet, then move the managed ref to the unsafe head. */
const fold = (context: JobContext, history: "all" | number, progress: Progress): Effect.Effect<Folded, unknown> =>
  Effect.gen(function*() {
    const gitDir = gitDirOf(context)
    // An unborn HEAD in a readable repository is one waiting for its first commit, not a failure.
    const born = yield* Effect.option(git(["rev-parse", "--verify", "-q", "HEAD"], { cwd: context.checkout }))
    if (born._tag === "None") {
      yield* git(["rev-parse", "--git-dir"], { cwd: context.checkout })
      progress.blockers([NO_COMMITS])
      return { ok: "empty" } as const
    }
    const tip = yield* isolate(gitDir, context.checkout, "origin")
    const chain = yield* firstParents(gitDir, null, tip)
    let before = yield* loadState(context)
    if (before.cursor !== null && !chain.includes(before.cursor)) {
      if (!(yield* rejoin(context, chain, before))) {
        return {
          ok: false,
          issue: issue("history_rewritten", "The checkout no longer contains the line's tip.", "Reattach the line.")
        } as const
      }
      before = yield* loadState(context)
    }
    const window = historyWindow(chain, history)
    const todo = before.cursor === null ? window.commits : chain.slice(chain.indexOf(before.cursor) + 1)
    const boundary = before.cursor === null ? window.boundary : null
    const layer = DeriveFlow.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(
        engine,
        Layer.succeed(Journal, context.l1.journal),
        Layer.succeed(Observation, context.observation)
      ))
    )
    let done = 0
    for (const oid of todo) {
      const info = yield* commitInfo(gitDir, oid)
      const patch = yield* patchOf(gitDir, oid)
      const commit: Commit = {
        oid,
        tree: info.tree,
        parents: [...info.parents],
        order: chain.indexOf(oid),
        diff: canonicalDigest(["patch", patch])
      }
      const derived = yield* DeriveFlow.DeriveFlow.execute({ line: context.init, commit }).pipe(Effect.provide(layer))
      done++
      if (derived.tag === "refused") {
        return {
          ok: false,
          issue: issue(
            "sync_refused",
            `Commit ${oid.slice(0, 12)} was refused: ${derived.reason}.`,
            "Reattach the line."
          )
        } as const
      }
      progress.derived(oid, done, todo.length, boundary)
    }
    const managed = yield* followUnsafe(context, refAuthorityOf(context))
    const after = yield* loadState(context)
    progress.blockers(blockersOf(after, managed))
    // An open incident holds arrivals until it closes; otherwise the line must have reached the checkout's tip.
    const held = after.incident !== null && after.held.some((commit) => commit.oid === tip)
    if (!held && after.cursor !== tip) {
      return {
        ok: false,
        issue: issue("sync_incomplete", `The line stopped at ${String(after.cursor).slice(0, 12)}.`, "Retry.")
      } as const
    }
    return { ok: true, tip, held } as const
  })

/**
 * Fold the checkout's first-parent history into the line: the last `history` commits on first attach, then every
 * commit after the line's cursor.
 *
 * @category jobs
 * @since 1.0.0
 * @throws {never}
 */
export const syncLine = (
  context: JobContext,
  history: "all" | number,
  progress: Progress
): Effect.Effect<void> =>
  Effect.gen(function*() {
    const folded = yield* fold(context, history, progress)
    if (folded.ok === "empty") return progress.settle({ state: "done", issue: NO_COMMITS })
    if (!folded.ok) return progress.settle({ state: "blocked", issue: folded.issue })
    if (folded.held) {
      const state = yield* loadState(context)
      return progress.settle({
        state: "blocked",
        oid: folded.tip,
        issue: repairIssue(state),
        repair: state.incident!.id
      })
    }
    progress.settle({ state: "done", oid: folded.tip })
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() =>
        progress.settle({
          state: "failed",
          issue: issue("sync_failed", `The line could not be synced: ${String(cause).slice(0, 400)}`, "Retry.")
        })
      )
    )
  )

const measurementOf = (proof: CoreProof, complete: boolean, at: number, cold: boolean): Measurement => ({
  oid: proof.subject.oid,
  proof: proofView(proof, at, cold),
  rows: proof.rows.map((row) => ({
    unit: row.unit,
    status: row.status,
    attempt: row.attempt,
    tries: [...row.tries],
    failure: row.failure
  })),
  complete,
  at
})

type Runtime = ReturnType<typeof runtimeOf>

/** Drive the line's open incident until no reconciliation request is pending; answers the state after it. */
const reconcile = (context: JobContext, layer: Runtime) =>
  Effect.gen(function*() {
    const before = yield* loadState(context)
    if (before.incident === null) return before
    yield* RepairFlow.RepairFlow.execute({ line: context.init, issuer: context.issuer, incident: before.incident.id })
      .pipe(Effect.provide(layer))
    yield* followUnsafe(context, refAuthorityOf(context))
    return yield* loadState(context)
  })

/**
 * Verify one revision of the line with Smithers build, after folding every commit the checkout has.
 *
 * @category jobs
 * @since 1.0.0
 * @throws {never}
 */
export const verifyLine = (context: JobContext, request: VerifyRequest, progress: Progress): Effect.Effect<void> =>
  Effect.gen(function*() {
    const loaded = yield* Effect.result(loadBuildEngine(context.buildFrom))
    const ledger = loaded._tag === "Failure"
      ? null
      : yield* Effect.orElseSucceed(loadLedger(context.buildFrom, `${context.stateDir}/quarantine`), () => null)
    if (loaded._tag === "Failure" || ledger === null) {
      return progress.settle({
        state: "blocked",
        issue: issue("build_unavailable", "Smithers build is not installed here.", "Install @smthrs/build-cli.")
      })
    }
    const folded = yield* fold(context, "all", progress)
    if (folded.ok === "empty") return progress.settle({ state: "blocked", issue: NO_COMMITS })
    if (!folded.ok) return progress.settle({ state: "blocked", issue: folded.issue })
    let state = yield* loadState(context)
    const oid = request.oid ?? state.unsafeHead
    const entry = state.spine.find((candidate) => candidate.oid === oid)
    if (oid === null || entry === undefined) {
      return progress.settle({
        state: "blocked",
        issue: issue("unknown_revision", `The line has no revision ${oid ?? "yet"}.`, "Commit it on the line's branch.")
      })
    }
    if (entry.units.length === 0 || requiredOf(entry.obligations).some((o) => o.blocker !== null)) {
      return progress.settle({
        state: "blocked",
        oid,
        issue: entry.units.length === 0
          ? issue("no_checks", "The revision has no checks to run.", "Add a test script or a GitHub workflow.")
          : issue("blocked_check", "A check of the revision cannot run here.", "Inspect the revision.")
      })
    }
    const signer = yield* signingKeyOf(context)
    const signing = signingOf(signer)
    const measured = new Map<string, CoreProof>()
    const layer = runtimeOf(
      context,
      loaded.success,
      ledger,
      signer,
      state,
      (proof) => measured.set(proof.subject.oid, proof),
      request.cold
    )
    state = yield* reconcile(context, layer)
    if (state.incident !== null) {
      return progress.settle({ state: "blocked", oid, issue: repairIssue(state), repair: state.incident.id })
    }
    const now = context.now()
    // The unverified unsafe head goes through the leapfrog verifier, which may promote it; a cold request runs it fresh.
    // A speculative check only measures.
    const leapfrog = !request.speculative && oid === state.unsafeHead && oid !== state.safeHead?.oid
    if (leapfrog) {
      const runs = yield* VerifyFlow.VerifyFlow.execute({ lineage: context.lineage, run: request.run }).pipe(
        Effect.provide(layer)
      )
      const last = runs.findLast((run) => run.oid === oid) ?? runs.at(-1)
      state = yield* loadState(context)
      const proof = measured.get(oid)
      const promoted = state.safeHead?.oid === oid && proof !== undefined && state.safeHead.proof === proof.id &&
        verify(proof, signing) === null
      // A cold request is answered cold only by a proof whose run measurably read no cache.
      const cold = request.cold && proof?.fresh === true
      if (proof !== undefined) progress.measured(measurementOf(proof, promoted && cold === request.cold, now, cold))
      if (promoted && cold === request.cold) {
        const view = proofView(proof, now, cold)
        progress.verified(view)
        return progress.settle({ state: "done", oid, proof: view })
      }
      if (promoted) {
        return progress.settle({
          state: "failed",
          oid,
          issue: issue("not_cold", "The cold run read the cache.", "Verify it cold again.")
        })
      }
      state = yield* reconcile(context, layer)
      const denied = last?.facts.filter((fact) => fact.startsWith("denied:") || fact.startsWith("refused:")) ?? []
      // A red run opened a repair that already closed: the revision failed, and the repair says what left the line.
      const closed = state.incident === null && last?.outcome === "diverged" ? state.closed.at(-1) : undefined
      return progress.settle({
        state: state.incident === null ? "failed" : "blocked",
        oid,
        repair: state.incident?.id ?? closed?.id ?? null,
        issue: state.incident !== null
          ? repairIssue(state)
          : closed !== undefined
          ? issue(
            "failed_check",
            `A check failed. Repair ${closed.id.slice(0, 12)} ${closed.outcome}${
              closed.blamed.length > 0 ? ` ${closed.blamed.map((blamed) => blamed.slice(0, 12)).join(", ")}` : ""
            }.`,
            "Fix it and verify again."
          )
          : issue(
            "not_verified",
            `Verification ended ${last?.outcome ?? "without a run"}${
              denied.length > 0 ? `: ${denied.join(", ")}` : ""
            }.`,
            "Inspect the revision."
          )
      })
    }
    const audited = yield* Effect.result(
      AuditFlow.execute({ lineage: context.lineage, oid, cold: request.cold, run: request.run }).pipe(
        Effect.provide(layer)
      )
    )
    if (audited._tag === "Failure" && String(audited.failure).includes("runner:lost")) {
      // The runner measures only revisions planned over the line's current graph.
      return progress.settle({
        state: "blocked",
        oid,
        issue: issue("stale_graph", "The revision was planned over an older graph of the line.", "Verify HEAD.")
      })
    }
    if (audited._tag === "Failure") return yield* Effect.fail(audited.failure)
    const proof = audited.success
    state = yield* loadState(context)
    const current = currentFor(state, oid)
    const refused = [
      ...(current === null
        ? ["off_line"]
        : denials(proof, { ...current, signing }).map((d) => `${d.condition}:${d.detail}`)),
      // A cold audit's proof is cold only when its run measurably read no cache.
      ...(request.cold && !proof.fresh ? ["fresh_means_fresh:not_cold"] : [])
    ]
    progress.measured(measurementOf(proof, refused.length === 0, now, request.cold && proof.fresh))
    if (refused.length === 0) {
      return progress.settle({ state: "done", oid, proof: proofView(proof, now, request.cold) })
    }
    const red = proof.rows.some((row) => row.status === "failed")
    if (request.speculative) {
      return progress.settle({
        state: "failed",
        oid,
        issue: issue(
          red ? "failed_check" : "not_verified",
          `Speculative check failed: ${refused.join(", ")}.`,
          "Fix it."
        )
      })
    }
    const safeIndex = state.safeHead === null ? -1 : spineIndex(state, state.safeHead.oid)
    if (red && spineIndex(state, oid) <= safeIndex) {
      // A proved revision failed a fresh run: its proof and every later one are revoked and the line reconciles.
      const anchor = [...state.anchors].reverse().find((a) => spineIndex(state, a.oid) < spineIndex(state, oid))
      yield* Effect.provideService(
        applyEvent(state, {
          tag: "Diverged",
          base: anchor?.oid ?? entry.parents[0] ?? oid,
          proposed: oid,
          predicate: canonicalDigest(["audit", proof.id]),
          trigger: "audit"
        }),
        Journal,
        context.l1.journal
      )
      state = yield* reconcile(context, layer)
    }
    progress.settle({
      state: state.incident === null ? "failed" : "blocked",
      oid,
      repair: state.incident?.id ?? null,
      issue: state.incident !== null
        ? repairIssue(state)
        : issue("not_verified", `Verification failed: ${refused.join(", ")}.`, "Inspect the revision.")
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() =>
        progress.settle({
          state: "failed",
          issue: issue("verify_failed", `Verification could not run: ${String(cause).slice(0, 400)}`, "Retry.")
        })
      )
    )
  )

/**
 * Drive the line's open incident `id` again; settles `done` once it closed and `blocked` while it stays open or when
 * no open incident has that id.
 *
 * @category jobs
 * @since 1.0.0
 * @throws {never}
 */
export const repairLine = (context: JobContext, id: string, progress: Progress): Effect.Effect<void> =>
  Effect.gen(function*() {
    const open = (yield* loadState(context)).incident
    if (open === null || open.id !== id) {
      return progress.settle({
        state: "blocked",
        issue: issue("missing", "No open repair has that id.", "Run smithers-ci repairs.")
      })
    }
    const loaded = yield* Effect.result(loadBuildEngine(context.buildFrom))
    const ledger = loaded._tag === "Failure"
      ? null
      : yield* Effect.orElseSucceed(loadLedger(context.buildFrom, `${context.stateDir}/quarantine`), () => null)
    if (loaded._tag === "Failure" || ledger === null) {
      return progress.settle({
        state: "blocked",
        issue: issue("build_unavailable", "Smithers build is not installed here.", "Install @smthrs/build-cli.")
      })
    }
    const before = yield* loadState(context)
    const signer = yield* signingKeyOf(context)
    const layer = runtimeOf(context, loaded.success, ledger, signer, before, () => undefined)
    const state = yield* reconcile(context, layer)
    progress.settle(
      state.incident === null
        ? { state: "done", repair: id }
        : { state: "blocked", repair: state.incident.id, issue: repairIssue(state) }
    )
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() =>
        progress.settle({
          state: "failed",
          issue: issue("repair_failed", `The repair could not run: ${String(cause).slice(0, 400)}`, "Retry.")
        })
      )
    )
  )
