/**
 * The wire protocol between a page and a presence room: who is on a page, and
 * where, live. One WebSocket per page, all JSON text.
 *
 * - **A page sends its state.** A `state` frame carries the participant's own
 *   opaque state, such as JSON of where they are. The room relays it and
 *   never reads it.
 * - **The room sends the roster.** After every change, each connection
 *   receives a `roster` frame: every participant in join order, itself
 *   included, with `self` naming its own connection id.
 * - **Frames are capped.** A state holds at most {@link maxStateBytes} and a
 *   page's frame at most {@link maxFrameBytes}, in UTF-8 bytes. A frame over
 *   the cap closes the socket with {@link CloseCode.tooBig}; a binary or
 *   malformed frame with {@link CloseCode.unsupported}.
 * - **Frames are paced.** A page sends at most one state per
 *   {@link stateIntervalMs}. The room accepts at most
 *   {@link maxStatesPerSecond} frames from one connection in a second and
 *   closes a faster one with {@link CloseCode.tooFast}.
 * - **Close codes say whether to come back.** {@link isFinal} is true for a
 *   close that ends the connection for good; any other close reconnects after
 *   {@link reconnect}'s backoff.
 *
 * The module is pure, so the room in a Worker and the page in a browser share
 * one definition.
 *
 * @since 1.0.0-rc.17
 */

import { RetryPolicy } from "@smthrs/flow"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { fits, participantOf, rosterFrame } from "./internal/PresenceWire.ts"

/**
 * The largest state one participant may hold: 1 KiB of UTF-8.
 *
 * The encoded frame must also fit {@link maxFrameBytes}: JSON escaping can make
 * a state within this limit too large to send.
 *
 * @category constants
 * @since 1.0.0-rc.17
 */
export const maxStateBytes = 1024

/**
 * The largest frame a page may send: 2 KiB of UTF-8.
 *
 * @category constants
 * @since 1.0.0-rc.17
 */
export const maxFrameBytes = 2048

/**
 * The most connections one room holds at once.
 *
 * @category constants
 * @since 1.0.0-rc.17
 */
export const maxParticipants = 256

/**
 * The most host-only data one connection may carry: 512 bytes of UTF-8.
 *
 * @category constants
 * @since 1.0.0-rc.17
 */
export const maxDataBytes = 512

/**
 * The shortest time between two states a page sends: 100 ms. A page holds a
 * newer state back until it has passed, then sends only the latest.
 *
 * @category constants
 * @since 1.0.0-rc.17
 */
export const stateIntervalMs = 100

/**
 * The most state frames the room accepts from one connection in one second:
 * 20, twice what {@link stateIntervalMs} lets a page send, so ordinary network
 * jitter never trips it. One more closes the socket with
 * {@link CloseCode.tooFast}; a page whose frames bunch up after a stall of
 * over a second reconnects and sends its latest state again.
 *
 * @category constants
 * @since 1.0.0-rc.17
 */
export const maxStatesPerSecond = 20

/**
 * The close codes the room uses.
 *
 * - `left` (1000): the page left, or the room closed normally; final.
 * - `unsupported` (1003): a binary frame, or one {@link decodeClientFrame}
 *   refuses, a state over {@link maxStateBytes} included; final.
 * - `noAccess` (1008): the participant may not join, or lost access; final.
 * - `tooBig` (1009): a frame over {@link maxFrameBytes}; final.
 * - `changed` (1012): the host changed this connection's identity or access;
 *   the page reconnects and joins as the new one.
 * - `full` (1013): the room holds {@link maxParticipants} already; the page
 *   reconnects later.
 * - `tooFast` (4029): over {@link maxStatesPerSecond} frames in one second;
 *   the page reconnects later.
 *
 * A connection that drops without a close frame arrives as 1006 and
 * reconnects too.
 *
 * @category constants
 * @since 1.0.0-rc.17
 */
export const CloseCode = {
  left: 1000,
  unsupported: 1003,
  noAccess: 1008,
  tooBig: 1009,
  changed: 1012,
  full: 1013,
  tooFast: 4029
} as const

/**
 * Whether a close code ends the connection for good: no reconnect follows.
 *
 * @category close codes
 * @since 1.0.0-rc.17
 */
export const isFinal = (code: number): boolean =>
  code === CloseCode.left || code === CloseCode.unsupported || code === CloseCode.noAccess ||
  code === CloseCode.tooBig

/**
 * How a page reconnects after a close that is not final: after `initialMs`,
 * doubling up to `maxMs`, at most `maxAttempts` times in a row. A connection
 * that receives a roster resets the count.
 *
 * @category constants
 * @since 1.0.0-rc.17
 */
export const reconnect = { initialMs: 1_000, maxMs: 30_000, maxAttempts: 10 } as const

/** {@link reconnect} as a retry policy; the first connection counts as an attempt. */
const reconnectPolicy = RetryPolicy.make({
  initialMs: reconnect.initialMs,
  factor: 2,
  maxMs: reconnect.maxMs,
  maxAttempts: reconnect.maxAttempts + 1
})

/**
 * The delay before reconnect attempt `attempt` (1 for the first), or
 * `undefined` once `reconnect.maxAttempts` attempts have been spent.
 *
 * @category close codes
 * @since 1.0.0-rc.17
 */
export const reconnectDelay = (attempt: number): number | undefined =>
  Option.getOrUndefined(RetryPolicy.nextDelay(reconnectPolicy, attempt))

/**
 * What a participant may do on the page the room covers: change it
 * (`write`) or only watch (`read`). The room reports it and enforces nothing
 * with it.
 *
 * @category models
 * @since 1.0.0-rc.17
 */
export type Access = "read" | "write"

/**
 * One connection in a room.
 *
 * @category models
 * @since 1.0.0-rc.17
 */
export interface Participant {
  /** The connection's id: a UUID the room makes when it joins. */
  readonly id: string
  /** Who it is, as the host's authentication says. */
  readonly principal: string
  /** The name to show, such as a GitHub login. */
  readonly name: string
  /** What the host lets it do. */
  readonly access: Access
  /** The page's own opaque state, at most {@link maxStateBytes}; `null` until it sends one. */
  readonly state: string | null
}

/**
 * A page's frame: its latest state.
 *
 * @category models
 * @since 1.0.0-rc.17
 */
export interface ClientFrame {
  readonly type: "state"
  readonly state: string | null
}

/**
 * The room's frame: every participant in join order, `self` included.
 *
 * @category models
 * @since 1.0.0-rc.17
 */
export interface ServerFrame {
  readonly type: "roster"
  /** This connection's own participant id. */
  readonly self: string
  readonly participants: ReadonlyArray<Participant>
}

const State = Schema.NullOr(
  Schema.String.check(
    Schema.makeFilter((state: string) => fits(state, maxStateBytes), {
      expected: `a state of at most ${maxStateBytes} bytes`
    })
  )
)

const ParticipantSchema = Schema.Struct({
  id: Schema.String,
  principal: Schema.String,
  name: Schema.String,
  access: Schema.Literals(["read", "write"]),
  state: State
})

const decodeClient = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ type: Schema.Literal("state"), state: State }))
)

const decodeServer = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("roster"),
      self: Schema.String,
      participants: Schema.Array(ParticipantSchema).check(Schema.isMaxLength(maxParticipants))
    })
  )
)

/**
 * Encodes a page's frame as a text frame.
 *
 * @category encoding
 * @since 1.0.0-rc.17
 */
export const encodeClientFrame = (frame: ClientFrame): string => JSON.stringify({ type: "state", state: frame.state })

/**
 * Decodes a page's text frame, or `undefined` for text over
 * {@link maxFrameBytes}, malformed JSON, any other shape, or a state over
 * {@link maxStateBytes}.
 *
 * @category decoding
 * @since 1.0.0-rc.17
 */
export const decodeClientFrame = (text: string): ClientFrame | undefined =>
  fits(text, maxFrameBytes) ? Option.getOrUndefined(decodeClient(text)) : undefined

/**
 * Encodes a room's frame as a text frame.
 *
 * @category encoding
 * @since 1.0.0-rc.17
 */
export const encodeServerFrame = (frame: ServerFrame): string =>
  rosterFrame(frame.self, JSON.stringify(frame.participants.map(participantOf)))

/**
 * Decodes a room's text frame, or `undefined` for malformed JSON, any other
 * shape, more than {@link maxParticipants} participants, or a state over
 * {@link maxStateBytes}.
 *
 * @category decoding
 * @since 1.0.0-rc.17
 */
export const decodeServerFrame = (text: string): ServerFrame | undefined => Option.getOrUndefined(decodeServer(text))
