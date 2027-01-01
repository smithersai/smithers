/**
 * The TypeScript client (`import { Factory } from "smithers-ci"`): the 20 methods with decoded inputs and outputs,
 * an ordered event stream, and an in-process backend over the factory command core.
 *
 * A client decodes every input before it is sent and every output before it is returned, with the same semantic
 * decoder every other surface uses, so it cannot receive a schema-valid lie. A domain error is thrown as a
 * `FactoryError` carrying the wire error body. When a write's outcome is unknown, `operation({ key })` resolves it.
 *
 * @since 1.0.0
 */

import { type Dispatch, execute, type LineStore, type Principal } from "../factory/Commands.ts"
import { type Method, METHODS } from "./Schema.ts"
import { decodeInput, decodeOutput } from "./SemanticDecode.ts"
import type { ErrorBody, Event, Inputs, Outputs } from "./Wire.ts"

/**
 * A domain error from the line.
 *
 * @category errors
 * @since 1.0.0
 */
export class FactoryError extends Error {
  readonly body: ErrorBody
  constructor(body: ErrorBody) {
    super(body.message)
    this.name = "FactoryError"
    this.body = body
  }
}

/**
 * A reply from a backend.
 *
 * @category models
 * @since 1.0.0
 */
export type Reply =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: ErrorBody }

/**
 * Where a client sends its calls: in process, over HTTP, or any other transport.
 *
 * @category models
 * @since 1.0.0
 */
export interface Backend {
  readonly call: (name: Method, input: unknown) => Promise<Reply>
  /** Resolve `true` once an event after `seq` may exist, or `false` when the stream has ended. */
  readonly wait: (seq: number) => Promise<boolean>
  readonly close: () => Promise<void>
}

/**
 * A factory client.
 *
 * @category models
 * @since 1.0.0
 */
export type FactoryClient = { readonly [M in Method]: (input: Inputs[M]) => Promise<Outputs[M]> } & {
  /** Ordered events after `after`, following the line until the backend ends the stream. */
  readonly watch: (input: { readonly after?: number }) => AsyncIterable<Event>
  readonly close: () => Promise<void>
}

const local = (code: ErrorBody["code"], message: string): ErrorBody => ({
  code,
  message,
  remedy: code === "invalid" ? "Fix the request." : "Retry.",
  retryable: code !== "invalid",
  request: "client",
  currentRev: null
})

/**
 * A client over a backend.
 *
 * @category constructors
 * @since 1.0.0
 * @throws {never}
 */
export const connect = (backend: Backend): FactoryClient => {
  const invoke = async <M extends Method>(name: M, input: Inputs[M]): Promise<Outputs[M]> => {
    const decoded = decodeInput(name, input)
    if (!decoded.ok) throw new FactoryError(local("invalid", `Invalid ${decoded.issues[0]!.path}`))
    const reply = await backend.call(name, decoded.value)
    if (!reply.ok) throw new FactoryError(reply.error)
    const checked = decodeOutput(name, reply.value)
    if (!checked.ok) throw new FactoryError(local("unknown", `The ${name} reply is not valid.`))
    return checked.value
  }
  const methods = Object.fromEntries(
    METHODS.map((name) => [name, (input: Inputs[typeof name]) => invoke(name, input)])
  ) as { readonly [M in Method]: (input: Inputs[M]) => Promise<Outputs[M]> }
  const watch = (input: { readonly after?: number }): AsyncIterable<Event> => ({
    [Symbol.asyncIterator]: async function*() {
      let cursor = input.after ?? 0
      while (true) {
        const page = await invoke("events", { after: cursor })
        for (const event of page.items) yield event
        cursor = page.next
        if (!page.more && !(await backend.wait(cursor))) return
      }
    }
  })
  return { ...methods, watch, close: backend.close }
}

/**
 * An in-process backend over the command core: one line, one principal, a clock and the host that runs
 * dispatched work.
 *
 * @category backends
 * @since 1.0.0
 */
export interface LocalBackend extends Backend {
  readonly store: () => LineStore
  /** Replace the store (as a host does when work progresses) and wake watchers. */
  readonly update: (next: (store: LineStore) => LineStore) => void
}

/**
 * Create an in-process backend.
 *
 * @category backends
 * @since 1.0.0
 * @throws {never}
 */
export const localBackend = (options: {
  readonly store: LineStore
  readonly principal: Principal
  readonly clock: () => number
  readonly onDispatch: (dispatch: Dispatch) => void
}): LocalBackend => {
  let store = options.store
  let closed = false
  let requests = 0
  let waiters: Array<() => void> = []
  const wake = (): void => {
    const woken = waiters
    waiters = []
    for (const resolve of woken) resolve()
  }
  return {
    store: () => store,
    update: (next) => {
      store = next(store)
      wake()
    },
    call: async (name, input) => {
      if (closed) return { ok: false, error: local("unavailable", "The client is closed.") }
      requests++
      const result = execute(store, options.principal, name, input, options.clock(), `req_${requests}`)
      const grew = result.store.log.seq > store.log.seq
      store = result.store
      if (result.dispatch !== null) options.onDispatch(result.dispatch)
      if (grew) wake()
      return result.outcome.ok ? { ok: true, value: result.outcome.value } : result.outcome
    },
    wait: (seq) =>
      closed
        ? Promise.resolve(false)
        : store.log.seq > seq
        ? Promise.resolve(true)
        : new Promise<boolean>((resolve) => waiters.push(() => resolve(!closed))),
    close: async () => {
      closed = true
      wake()
    }
  }
}

/**
 * The factory client namespace.
 *
 * @category constructors
 * @since 1.0.0
 */
export const Factory = { connect, local: localBackend, FactoryError } as const
