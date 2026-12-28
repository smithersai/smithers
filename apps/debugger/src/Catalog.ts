/**
 * The command catalog: the flows under `flows/`, scanned by `@smthrs/fs` and
 * projected by Incur onto a command line, HTTP and MCP. A user's script is
 * never mounted here, so no script can replace a command.
 */
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import { FileRouter, FlowInvoker, FsError, Incur } from "@smthrs/fs"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { fileURLToPath } from "node:url"

export const name = "smithers-debugger"

export const flowsRoot = fileURLToPath(new URL("../flows", import.meta.url))

/** Answers one command by name. */
export type Dispatch = (name: string, input: unknown) => Promise<unknown>

export class DispatchError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

const describe = (error: unknown): string => {
  if (error instanceof Error && "code" in error && typeof error.code === "string" && /^[a-z_]+$/.test(error.code)) return `${error.code}: ${error.message}`
  // An unexpected failure is the debugger's own bug: its text goes to the operator's stderr, never to the caller.
  process.stderr.write(`smithers-debugger: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  return "The command failed"
}

export type Cli = Effect.Success<ReturnType<typeof Incur.createCli>>

export const make = (dispatch: Dispatch): Promise<Cli> =>
  Effect.runPromise(
    Effect.gen(function*() {
      const { routes } = yield* FileRouter.scan({ root: flowsRoot })
      return yield* Incur.createCli(name, routes)
    }).pipe(
      Effect.provide(Layer.succeed(
        FlowInvoker.FlowInvoker,
        FlowInvoker.make({
          invoke: (invocation: FlowInvoker.Invocation) =>
            Effect.tryPromise({
              try: () => dispatch(invocation.name, invocation.input),
              catch: (error) =>
                new FsError.FsError({ code: "invocation_unavailable", method: invocation.name, description: describe(error) })
            })
        })
      )),
      Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))
    )
  )

/** Whether a failed `fetch` never reached a listener, so nothing ran and the command can be sent elsewhere. */
const undelivered = (error: unknown): boolean =>
  error instanceof Error && (error.cause as { readonly code?: unknown } | undefined)?.code === "ECONNREFUSED"

/** Sends each command to the debugger serving `url`. `token` is read for every call, so a new host's is picked up. */
export const remote = (url: string, token: () => string | undefined): Dispatch => async (command, input) => {
  let response: Response
  let text: string
  try {
    response = await fetch(`${url}/${command}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token() ?? ""}` },
      body: JSON.stringify(input ?? {})
    })
    text = await response.text()
  } catch (error) {
    throw undelivered(error)
      ? new DispatchError("host_gone", `No debugger answers ${url}`)
      : new DispatchError("host_lost", "The debugger stopped before it answered. Check `run list` before you send this again")
  }
  let body: { ok?: boolean; data?: unknown; error?: { code?: string; message?: string } }
  try {
    body = JSON.parse(text)
  } catch {
    throw new DispatchError("host_lost", `${url} did not answer as a debugger does`)
  }
  if (body.ok === false || !response.ok) {
    const message = body.error?.message ?? "The command failed"
    const coded = /^([a-z_]+): ([\s\S]*)$/.exec(message)
    // The listener's own refusals carry their code beside the message; a command's carries it in front.
    const own = /^[a-z_]+$/.test(body.error?.code ?? "") ? body.error!.code! : "failed"
    throw new DispatchError(coded?.[1] ?? own, coded?.[2] ?? message)
  }
  return body.data
}
