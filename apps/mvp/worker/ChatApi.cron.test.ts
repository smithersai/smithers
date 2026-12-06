// Belt-and-suspenders Cloudflare Cron Trigger on ChatApi (worker/ChatApi.ts, worker/ChatApiProgram.ts,
// docs/features/ci.md#schedules): proves ChatApi declares `crons: ["*/5 * * * *"]`, that Alchemy's
// CronEventSource dispatches `scheduled` events for that expression to `Cron.scheduledWake` / `Cron.ticker`
// idempotently when REPO_FLOWS=true with clean bounded telemetry, and that REPO_FLOWS=false is a clean no-op.
import * as Cloudflare from "@alchemy.run/cloudflare"
import { RuntimeContext } from "alchemy"
import { Self } from "alchemy/Self"
import { Context, Effect, Layer, Logger, Metric } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, test } from "vitest"
import { CRON_TICK_SCHEDULE, props } from "./ChatApi.ts"
import * as Cron from "./ci/Cron.vibe"
import * as Flows from "./Flows.vibe"

const MINUTE = 60_000
const T0 = Math.floor(Date.now() / MINUTE) * MINUTE - 10 * MINUTE

interface Started {
  readonly flow: string
  readonly executionId: string
  readonly payload: unknown
}

type LogLine = ReturnType<typeof Logger.formatStructured.log>

const runCronDispatch = async (options: {
  readonly repoFlows: boolean
  readonly appConfigured: boolean
  readonly events: ReadonlyArray<{ readonly time: number; readonly cron: string; readonly scheduledTime: number }>
  readonly onStart?: (
    flow: string,
    executionId: string,
    payload: unknown,
    attempt: number,
  ) => Effect.Effect<void, Flows.StartConflict | Flows.StartUnavailable>
}) => {
  const started: Array<Started> = []
  const logs: Array<LogLine> = []
  const registry: Metric.MetricRegistry = new Map()
  const listeners: Array<(event: unknown) => unknown> = []
  const bound: Array<{ readonly id: string; readonly data: unknown }> = []
  let attempts = 0

  const starter = Flows.FlowStarter.of({
    start: (flow, { executionId, payload }) => {
      attempts += 1
      if (options.onStart !== undefined) {
        return options.onStart(flow._tag, executionId, payload, attempts)
      }
      return Effect.sync(() => void started.push({ flow: flow._tag, executionId, payload }))
    },
  })

  const runtimeContext = {
    listen: (fn: (event: unknown) => unknown) => Effect.sync(() => void listeners.push(fn)),
  } as unknown as Context.Service.Shape<typeof RuntimeContext>

  const worker = {
    Type: "Cloudflare.Worker",
    LogicalId: "ChatApi",
    bind: (id: string, data: unknown) => Effect.sync(() => void bound.push({ id, data })),
  } as unknown as Cloudflare.Worker

  const workerTag = Self<Cloudflare.Worker>("Cloudflare.Worker")

  const captureLogger = Logger.make((entry) => {
    logs.push(Logger.formatStructured.log(entry))
  })

  await Effect.runPromise(
    Effect.gen(function* () {
      const wake = yield* Cron.scheduledWake({
        repoFlows: options.repoFlows,
        appConfigured: options.appConfigured,
      })
      yield* Cloudflare.Workers.cron(CRON_TICK_SCHEDULE, (controller) =>
        wake(controller).pipe(Effect.provideService(Flows.FlowStarter, starter)),
      )

      for (const event of options.events) {
        yield* TestClock.setTime(event.time)
        const workerEvent = {
          kind: "Cloudflare.Workers.WorkerEvent",
          type: "scheduled",
          input: {
            cron: event.cron,
            scheduledTime: event.scheduledTime,
            noRetry: () => undefined,
          },
          env: {},
          context: {},
        }
        for (const listener of listeners) {
          const eff = listener(workerEvent)
          if (Effect.isEffect(eff)) yield* eff as Effect.Effect<void>
        }
      }
    }).pipe(
      Effect.provide(
        Cloudflare.Workers.CronEventSourceLive.pipe(
          Layer.provide(Layer.succeed(workerTag, worker) as unknown as Layer.Layer<Cloudflare.Worker>),
        ),
      ),
      Effect.provideService(RuntimeContext, runtimeContext),
      Effect.provide(TestClock.layer()),
      Effect.provideService(Metric.MetricRegistry, registry),
      Effect.provideService(Logger.CurrentLoggers, new Set([captureLogger])),
    ),
  )

  const tickCount = (outcome: string) =>
    Effect.runSync(
      Metric.value(Metric.withAttributes(Cron.ticks, { outcome })).pipe(
        Effect.provideService(Metric.MetricRegistry, registry),
      ),
    ).count

  return { started, logs, bound, tickCount }
}

describe("ChatApi Cloudflare Cron Trigger", () => {
  test("ChatApi declares crons: [\"*/5 * * * *\"]", () => {
    expect(CRON_TICK_SCHEDULE).toBe("*/5 * * * *")
    expect(props.crons).toEqual(["*/5 * * * *"])
  })

  test("when REPO_FLOWS=true, scheduled handler invokes Cron.ticker idempotently per minute window and records bounded non-secret telemetry", async () => {
    const result = await runCronDispatch({
      repoFlows: true,
      appConfigured: true,
      events: [
        { time: T0 + 5_000, cron: CRON_TICK_SCHEDULE, scheduledTime: T0 },
        // Second scheduled fire in the same minute window: Flows.startEachWindow deduplicates.
        { time: T0 + 25_000, cron: CRON_TICK_SCHEDULE, scheduledTime: T0 },
        // Different cron expression: CronEventSource ignores it.
        { time: T0 + 30_000, cron: "0 0 * * *", scheduledTime: T0 },
        // Next minute window: starts a fresh triggers/Tick execution.
        { time: T0 + MINUTE + 5_000, cron: CRON_TICK_SCHEDULE, scheduledTime: T0 + MINUTE },
      ],
    })

    expect(result.bound).toEqual([{ id: "Cron(*/5 * * * *)", data: { crons: ["*/5 * * * *"] } }])
    expect(result.started).toEqual([
      { flow: "triggers/Tick", executionId: `triggers/tick:${T0}`, payload: { from: T0, until: T0 + MINUTE } },
      {
        flow: "triggers/Tick",
        executionId: `triggers/tick:${T0 + MINUTE}`,
        payload: { from: T0 + MINUTE, until: T0 + 2 * MINUTE },
      },
    ])

    const wakeLogs = result.logs.filter((entry) => entry.message === "ci.schedule.cron_wake")
    expect(wakeLogs).toHaveLength(3)
    for (const entry of wakeLogs) {
      expect(Object.keys(entry.annotations).sort()).toEqual(["cron", "outcome", "scheduledTime"])
      expect(entry.annotations).toMatchObject({ cron: "*/5 * * * *", outcome: "triggered" })
      expect(JSON.stringify(entry.annotations)).not.toMatch(/secret|token|key|password|authorization/i)
    }
    expect(result.tickCount("not_started")).toBe(0)
  })

  test("when REPO_FLOWS=true, treats StartConflict (already started by an alarm) as idempotent and recovers after StartUnavailable", async () => {
    const recorded: Array<Started> = []
    const result = await runCronDispatch({
      repoFlows: true,
      appConfigured: true,
      events: [
        // Attempt 1 fails StartUnavailable -> counted as not_started, not memoized.
        { time: T0 + 5_000, cron: CRON_TICK_SCHEDULE, scheduledTime: T0 },
        // Attempt 2 hits StartConflict (e.g. a FlowExecution alarm started it first) -> idempotent success.
        { time: T0 + 10_000, cron: CRON_TICK_SCHEDULE, scheduledTime: T0 },
        // Attempt 3 in same window -> memoized by Flows.startEachWindow, no extra start call.
        { time: T0 + 20_000, cron: CRON_TICK_SCHEDULE, scheduledTime: T0 },
        // Next window -> starts cleanly.
        { time: T0 + MINUTE + 5_000, cron: CRON_TICK_SCHEDULE, scheduledTime: T0 + MINUTE },
      ],
      onStart: (flow, executionId, payload, attempt) => {
        if (attempt === 1) return Effect.fail(new Flows.StartUnavailable({ errorCode: "unreachable" }))
        if (attempt === 2) return Effect.fail(new Flows.StartConflict())
        return Effect.sync(() => void recorded.push({ flow, executionId, payload }))
      },
    })

    expect(result.tickCount("not_started")).toBe(1)
    expect(recorded).toEqual([
      {
        flow: "triggers/Tick",
        executionId: `triggers/tick:${T0 + MINUTE}`,
        payload: { from: T0 + MINUTE, until: T0 + 2 * MINUTE },
      },
    ])
  })

  test("when REPO_FLOWS=false, scheduled handler is a clean no-op", async () => {
    const result = await runCronDispatch({
      repoFlows: false,
      appConfigured: true,
      events: [{ time: T0 + 5_000, cron: CRON_TICK_SCHEDULE, scheduledTime: T0 }],
    })

    expect(result.started).toEqual([])
    expect(result.logs).toEqual([])
    expect(result.tickCount("not_started")).toBe(0)
  })

  test("when the GitHub App is unconfigured, scheduled handler is a clean no-op even if REPO_FLOWS=true", async () => {
    const result = await runCronDispatch({
      repoFlows: true,
      appConfigured: false,
      events: [{ time: T0 + 5_000, cron: CRON_TICK_SCHEDULE, scheduledTime: T0 }],
    })

    expect(result.started).toEqual([])
    expect(result.logs).toEqual([])
    expect(result.tickCount("not_started")).toBe(0)
  })
})
