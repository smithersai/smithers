import { Context, Data, Effect, Layer, Redacted } from "effect"
import type { HubTransportError } from "../protocol/Errors.ts"
import { HubClient } from "./HubClient.ts"

export class ClipboardError extends Data.TaggedError("ClipboardError")<{
  readonly message: string
}> {}

/**
 * The one place a pairing credential leaves the app: the person's clipboard, on their click.
 * It takes a `Redacted` so the value can't reach a log or a view by accident on the way.
 */
export class Clipboard extends Context.Service<
  Clipboard,
  {
    readonly writeText: (text: Redacted.Redacted<string>) => Effect.Effect<void, ClipboardError>
  }
>()("@smthrs/sh/Clipboard") {}

export const ClipboardBrowser: Layer.Layer<Clipboard> = Layer.succeed(Clipboard, {
  writeText: (text) =>
    Effect.tryPromise({
      try: () => navigator.clipboard.writeText(Redacted.value(text)),
      // The browser's reason only; never the text that failed to copy.
      catch: () => new ClipboardError({ message: "Copy failed. Allow clipboard access and retry." }),
    }),
})

/** What the pairing box may show: where to connect and the command, with no credential in either. */
export interface PairingInfo {
  readonly mcpUrl: string
  readonly cliCommand: string
}

export type PairingCopyTarget = "token" | "command"

/**
 * Holds the MCP / CLI bearer credential the person asked for, outside the app's model.
 *
 * The model and its messages are what the view renders and what a message log records, so the
 * credential never enters either. `mint` returns only `PairingInfo`; `copy` writes the credential
 * (or the CLI command carrying it in `SMITHERS_TOKEN`) to the clipboard. Held credentials are
 * scoped to the signed-in `userId` so an account change can never reuse a prior account's token.
 */
export class PairingCredential extends Context.Service<
  PairingCredential,
  {
    readonly mint: (userId: string) => Effect.Effect<PairingInfo, HubTransportError>
    readonly copy: (
      userId: string,
      target: PairingCopyTarget,
    ) => Effect.Effect<void, HubTransportError | ClipboardError>
    readonly clear: () => Effect.Effect<void>
  }
>()("@smthrs/sh/PairingCredential") {
  static readonly layer = Layer.effect(
    PairingCredential,
    Effect.gen(function* () {
      const hub = yield* HubClient
      const clipboard = yield* Clipboard
      let held: {
        readonly userId: string
        readonly token: Redacted.Redacted<string>
        readonly info: PairingInfo
      } | null = null

      const mintHeld = (userId: string) =>
        hub.mintToken().pipe(
          Effect.map(({ token, mcpUrl }) => {
            held = {
              userId,
              token: Redacted.make(token),
              info: {
                mcpUrl,
                cliCommand: `smithers-sh attach --url ${mcpUrl.replace(/\/api\/mcp$/, "")}`,
              },
            }
            return held
          }),
        )

      return {
        mint: (userId) => mintHeld(userId).pipe(Effect.map((h) => h.info)),
        copy: (userId, target) =>
          Effect.gen(function* () {
            const current = held && held.userId === userId ? held : yield* mintHeld(userId)
            yield* clipboard.writeText(
              target === "token"
                ? current.token
                : Redacted.make(`SMITHERS_TOKEN=${Redacted.value(current.token)} ${current.info.cliCommand}`),
            )
          }),
        clear: () =>
          Effect.sync(() => {
            held = null
          }),
      }
    }),
  )
}
