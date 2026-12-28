/**
 * Bounded protocol-v0 framing for the branch-scoped read-only proxy.
 *
 * @since 0.2.0
 */

import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { readPackets } from "./bounded.ts"

const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

/** Frames a UTF-8 payload as one git pkt-line.
 * @private
 * @since 0.2.0
 */
export const packet = (line: string): string => (encoder.encode(line).length + 4).toString(16).padStart(4, "0") + line

/** Ref names cannot inject advertisement framing or capabilities.
 * @private
 * @since 0.2.0
 */
export const validBranch = (branch: string): boolean =>
  branch.length > 0 && branch.length <= 255 &&
  // eslint-disable-next-line no-control-regex -- Git ref syntax explicitly excludes ASCII controls.
  !/[\x00-\x20\x7f~^:?*[\\]/.test(branch) &&
  !branch.includes("..") && !branch.includes("@{") && !branch.includes("//") &&
  !branch.startsWith("-") && !branch.startsWith("/") && !branch.endsWith("/") && !branch.endsWith(".") &&
  branch.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"))

/**
 * Why a guest's negotiation goes no further:
 *
 * - `refused`: malformed, or it asks for something a scoped guest can't have;
 * - `not_advertised`: well formed, but it wants a commit that is neither the branch's tip nor one the host says it
 *   served. The branch moved after discovery, or the guest is probing;
 * - `too_large`: past {@link maxNegotiationBytes}, or {@link maxForwardedBytes} of it to send on.
 *
 * @private
 * @since 0.2.0
 */
export type Refusal = "refused" | "not_advertised" | "too_large"

/**
 * The most decoded bytes one request may send. Past 16,384 haves, git sends about an eleventh of the history per
 * request, 50 bytes a commit, so this admits a branch of about 7 million commits.
 */
const maxNegotiationBytes = 32 * 1024 * 1024

/** The most of a request that is kept and sent on: its wants, and the haves that survive. */
const maxForwardedBytes = 1024 * 1024

/**
 * Validates every byte of a guest's negotiation as it arrives, and answers what to send upstream. `served` holds the
 * tips the host has already let this guest read. Every other `have` is dropped as it is read: the upstream's ACK would
 * tell the guest which private objects exist, and keeping them would grow with the history.
 *
 * A lone flush asks for nothing, and answers the empty string. Git sends one before each request larger than its
 * `http.postBuffer`, 1 MiB by default, to learn whether the server would take that request.
 *
 * @private
 * @since 0.2.0
 */
export const negotiation = <E>(
  stream: Stream.Stream<Uint8Array, E>,
  tip: string,
  served: ReadonlyArray<string>
): Effect.Effect<string, Refusal> =>
  Effect.suspend(() => {
    const known = new Set(served.length === 0 ? [] : [tip, ...served])
    let phase: "want" | "have" | "end" = "want"
    let wants = 0
    let result = ""
    let refusal: Refusal | undefined
    let received = 0
    let framed = 0
    const refuse = (reason: Refusal = "refused") => {
      refusal = reason
      return false
    }
    const keep = (line: string) => {
      result += line
      return result.length <= maxForwardedBytes || refuse("too_large")
    }
    const onPacket = (payload: Uint8Array | null): boolean => {
      framed += 4 + (payload?.length ?? 0)
      if (phase === "end") return refuse()
      if (payload === null) {
        if (wants === 0) {
          phase = "end"
          return true
        }
        phase = phase === "want" ? "have" : "end"
        return keep("0000")
      }
      let line: string
      try {
        line = decoder.decode(payload).replace(/\n$/, "")
      } catch {
        return refuse()
      }
      if (phase === "want") {
        const match = /^want ([0-9a-f]{40})((?: (?:multi_ack_detailed|side-band-64k|ofs-delta))*)$/.exec(line)
        if (match === null || (wants > 0 && match[2] !== "")) return refuse()
        // Only a guest the host has served before was offered it, and only its ACKs are safe to pass back.
        if (known.size === 0 && match[2]!.includes("multi_ack_detailed")) return refuse()
        if (match[1] !== tip && !known.has(match[1]!)) return refuse("not_advertised")
        wants++
        return keep(packet(`${line}\n`))
      }
      if (line === "done") {
        phase = "end"
        return keep(packet("done\n"))
      }
      const have = /^have ([0-9a-f]{40})$/.exec(line)?.[1]
      if (have === undefined) return refuse()
      return known.has(have) ? keep(packet(`${line}\n`)) : true
    }
    return readPackets(
      Stream.tap(stream, (chunk) =>
        Effect.sync(() => {
          received += chunk.length
        })),
      maxNegotiationBytes,
      onPacket
    ).pipe(
      Effect.mapError((): Refusal => "refused"),
      Effect.flatMap(({ truncated }) => {
        if (truncated) return Effect.fail<Refusal>("too_large")
        if (refusal !== undefined) return Effect.fail(refusal)
        // A stream that ends inside a packet, or in a malformed one, leaves bytes no packet accounts for.
        return phase === "end" && received === framed ? Effect.succeed(result) : Effect.fail<Refusal>("refused")
      })
    )
  })
