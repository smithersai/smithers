/**
 * Which engine node a retry of a settled module run starts from, read from the
 * run's recorded steps.
 */
import type * as RunInspection from "@smthrs/engine-store/RunInspection"
import { describe, expect, it } from "vitest"
import * as RetryStep from "../src/internal/RetryStep.ts"

const attempt: RunInspection.Attempt = {
  attempt: 1,
  state: "finished",
  startedAtMs: 1,
  finishedAtMs: 2,
  outcome: null,
  error: null
}

const step = (
  nodeId: string,
  action: string | null,
  status: RunInspection.Step["status"] = "completed",
  options: { readonly kind?: string; readonly ran?: boolean } = {}
): RunInspection.Step => ({
  nodeId,
  action,
  kind: options.kind ?? "ActionCall",
  status,
  scheduledAtMs: 1,
  settledAtMs: 2,
  seq: 1,
  output: null,
  attempts: options.ran === false ? [] : [attempt]
})

const inspection = (steps: ReadonlyArray<RunInspection.Step>): RunInspection.Inspection =>
  ({
    run: { runId: "native" },
    steps,
    children: [],
    journal: { events: [], afterSeq: -1, nextSeq: -1, hasMore: false }
  }) as unknown as RunInspection.Inspection

const ran = inspection([
  step("root.load", "app/Load"),
  step("root.flow", null, "completed", { kind: "Flow" }),
  step("root.child", "app/Child", "failed", { kind: "FlowCall" }),
  step("root.work", "app/Work", "failed"),
  step("root.finish.a", "app/Finish"),
  step("root.finish.b", "app/Finish"),
  step("root.never", "app/Never", "skipped", { ran: false })
])

it("never retries across an irreversible write whose receipt was lost, even after the run failed", () => {
  const failed = {
    ...ran,
    run: {
      ...ran.run,
      failure: {
        tag: "@smthrs/flow/IrreversibleRetryRequiresIdempotencyKey",
        message: "[object]",
        action: "app/Work",
        attempts: 1,
        retryable: false
      }
    }
  }
  for (const from of [undefined, "app/Load", "root.work"]) {
    expect(RetryStep.selectForExecution("run-1", failed, from)).toMatchObject({
      _tag: "Refused",
      reason: expect.stringContaining("Check the destination")
    })
  }
  const other = { ...failed.run.failure, tag: "app/Failure", message: failed.run.failure.tag }
  expect(RetryStep.selectForExecution("run-1", { ...ran, run: { ...ran.run, failure: other } }, undefined))
    .toEqual({ _tag: "Step", nodeId: "root.work" })
})

describe("RetryStep.select", () => {
  it("starts from the last action step that failed when no step is named", () => {
    expect(RetryStep.select("run-1", ran, undefined)).toEqual({ _tag: "Step", nodeId: "root.work" })
  })

  it("refuses a run with no failed action step when no step is named", () => {
    expect(RetryStep.select("run-1", inspection([step("root.load", "app/Load")]), undefined)).toEqual({
      _tag: "Refused",
      reason: "run run-1 has no failed step; name the step to retry from"
    })
  })

  it("starts from the step an action name or a node id names", () => {
    expect(RetryStep.select("run-1", ran, "app/Load")).toEqual({ _tag: "Step", nodeId: "root.load" })
    expect(RetryStep.select("run-1", ran, "root.finish.b")).toEqual({ _tag: "Step", nodeId: "root.finish.b" })
  })

  it("distinguishes a scheduled action with no settled attempt from an unknown action", () => {
    const interrupted = { ...step("root.c", "Blocked", "running", { ran: false }), settledAtMs: null }
    const cancelled = inspection([step("root.a", "First"), step("root.b", "Second"), interrupted])
    for (const name of ["Blocked", "root.c"]) {
      expect(RetryStep.select("cancelled", cancelled, name)).toEqual({
        _tag: "Refused",
        reason:
          "run cancelled scheduled Blocked (root.c) but recorded no finished attempt. It cannot be a retry point. Retrying from an earlier step can repeat completed work."
      })
    }
  })

  it("does not silently retry a completed sibling that shares the interrupted action's name", () => {
    const interrupted = { ...step("root.b", "Save", "running", { ran: false }), settledAtMs: null }
    const cancelled = inspection([step("root.a", "Save"), interrupted])
    expect(RetryStep.select("cancelled", cancelled, "Save")).toMatchObject({
      _tag: "Refused",
      reason: expect.stringContaining("root.b")
    })
    expect(RetryStep.select("cancelled", cancelled, "root.a")).toEqual({ _tag: "Step", nodeId: "root.a" })
  })

  it("refuses a step that did not run, listing each action that did once", () => {
    for (const named of ["app/Nope", "app/Never", "root.flow", "app/Child"]) {
      expect(RetryStep.select("run-1", ran, named)).toEqual({
        _tag: "Refused",
        reason: `run run-1 ran no step ${named}; its steps are app/Load, app/Work, app/Finish`
      })
    }
  })

  it("refuses an action that ran more than once, listing its node ids", () => {
    expect(RetryStep.select("run-1", ran, "app/Finish")).toEqual({
      _tag: "Refused",
      reason: "run run-1 ran app/Finish 2 times; name one node: root.finish.a, root.finish.b"
    })
  })
})

describe("RetryStep.selectForExecution", () => {
  it("refuses a completed retry point when a parallel action has an unknown outcome", () => {
    const interrupted = { ...step("root.c", "Blocked", "running", { ran: false }), settledAtMs: null }
    const cancelled = inspection([step("root.a", "First"), step("root.b", "Second"), interrupted])
    for (const name of ["First", "root.b"]) {
      expect(RetryStep.selectForExecution("cancelled", cancelled, name)).toEqual({
        _tag: "Refused",
        reason:
          "run cancelled scheduled Blocked (root.c) but recorded no finished attempt. Retrying could repeat completed work. Check the journal and external effects before starting a new run."
      })
    }
  })

  it("names every unknown outcome instead of suggesting another step after cancellation", () => {
    const interrupted = { ...step("root.c", "Blocked", "running", { ran: false }), settledAtMs: null }
    const other = { ...step("root.d", null, "running", { ran: false }), settledAtMs: null }
    const source = inspection([step("root.a", "First"), interrupted, other])
    for (const name of [undefined, "Blocked", "root.c", "root.d", "First", "Missing"]) {
      const result = RetryStep.selectForExecution("cancelled", source, name)
      expect(result).toMatchObject({
        _tag: "Refused",
        reason: expect.stringContaining("scheduled Blocked (root.c), root.d")
      })
      expect(result).toMatchObject({ reason: expect.stringContaining("Check the journal and external effects") })
    }
  })

  it("preserves selection diagnostics and intentional replay when the run is fully settled", () => {
    const source = inspection([step("root.a", "First")])
    for (const name of ["First", "root.a", "Missing", undefined]) {
      expect(RetryStep.selectForExecution("settled", source, name)).toEqual(
        RetryStep.select("settled", source, name)
      )
    }
  })

  it("refuses the default failed step when an unnamed action has an unknown outcome", () => {
    const interrupted = { ...step("root.a", null, "running", { ran: false }), settledAtMs: null }
    const source = inspection([step("root.work", "Work", "failed"), interrupted])
    expect(RetryStep.selectForExecution("failed", source, undefined)).toMatchObject({
      _tag: "Refused",
      reason: expect.stringContaining("scheduled root.a")
    })
  })

  it("ignores an open structural node when the action outcomes are known", () => {
    const parent = { ...step("root", null, "running", { kind: "All", ran: false }), settledAtMs: null }
    const source = inspection([parent, step("root.work", "Work", "failed")])
    expect(RetryStep.selectForExecution("failed", source, undefined)).toEqual({ _tag: "Step", nodeId: "root.work" })
  })
})
