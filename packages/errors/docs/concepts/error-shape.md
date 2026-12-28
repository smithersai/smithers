---
title: "The shape of a SmithersError"
description: "The five fields a SmithersError carries, the guarantee attached to each, and the redaction contract that makes details and cause safe to write into a log."
sidebar:
  order: 2
---

`SmithersError` extends `Error` and adds five own fields. Every one of them
exists because a different reader needs it. The type guarantees `code`; the
constructor guarantees the others.

## The fields

| Field     | Type                                               | Guarantee                                                                                            |
| --------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `code`    | `SmithersErrorCode`                                | A documented code, closed by the type. The classification a caller branches on.                      |
| `summary` | `string`                                           | The message with every trailing documentation URL removed.                                           |
| `docsUrl` | `string`                                           | Always `ERROR_REFERENCE_URL`.                                                                        |
| `details` | `Readonly<Record<string, unknown>>` or `undefined` | An own property only when the constructor received one. Copied and frozen at the top level.          |
| `_tag`    | `string`                                           | The Effect tag: the class's own name, `"SmithersError"` or a subclass's. Enumerable, as Effect's is. |

`name` reports the tag too, and comes from the class's prototype, like
`Error.prototype.name`.

`message` and `cause` are inherited from `Error`. `message` is `summary` plus
the documentation URL; `cause` is present only when the caller supplied one.

JavaScript, a cast or an `any` value can get past the types. The constructor
then stores an unknown `code` as given: `isSmithersError` accepts the instance,
and `hasSmithersErrorShape` refuses it. Check an untyped code with
`isSmithersErrorCode` first. A summary of `undefined` or `null` becomes `""`, and
any other value becomes a string, so a missing summary does not replace the
failure with a `TypeError`.

## message, summary, and the documentation URL

The constructor appends `" See https://github.com/smithersai/smithers/blob/main/packages/errors/docs/reference/error-codes.md"` to the
summary and stores the un-suffixed text as `summary`.

The append is idempotent by construction. Before appending, the constructor
strips every trailing copy of the suffix, tolerating trailing whitespace and
whitespace between copies. Whitespace the summary itself ends with is kept.
Wrapping an error's `message` in a new `SmithersError` therefore produces the
same `message` and `summary` rather than a growing tail:

```ts
const first = new SmithersError("INVALID_INPUT", "no bot token")
first.message // "no bot token See https://github.com/smithersai/smithers/blob/main/packages/errors/docs/reference/error-codes.md"

const wrapped = new SmithersError("INVALID_INPUT", first.message)
wrapped.message // "no bot token See https://github.com/smithersai/smithers/blob/main/packages/errors/docs/reference/error-codes.md"
wrapped.summary // "no bot token"
```

Only a trailing suffix is stripped. A URL quoted in the middle of a sentence is
prose, so it stays and the pointer is still appended.

Two cases suppress the URL:

- `{ includeDocsUrl: false }` leaves it out, and still strips a suffix the
  summary already carried.
- A summary that is empty or entirely whitespace gets no suffix, because a
  message of just a URL tells a reader nothing.

Use `summary` when you render a failure somewhere the URL is noise. Use
`message` in a log or a stack trace, where the pointer is the point.

## details is copied, frozen, and shallow

`details` is caller-supplied context. The constructor copies the top-level
record and freezes the copy:

```ts
const details = { reason: "poll-failed", context: nested }
const error = new SmithersError("INTEGRATION_ERROR", "poll failed", details)

details.reason = "changed" // does not reach error.details
error.details // { reason: "poll-failed", context: nested }
Object.isFrozen(error.details) // true
```

The freeze is one level deep. Nested values are shared by reference, so
mutating an object you already attached does change what the error reports.
Attach values you will not touch again.

When the constructor receives no `details`, the instance has no own `details`
property at all. That is why `util.inspect` and `JSON.stringify` never print
`details: undefined` for an error that carries none.

## cause is stored verbatim, and absent when undefined

A `cause` of `undefined` is treated as no cause, so the instance has no own
`cause` property and inspection prints no `[cause]` line. A helper can always
spell the key and let its caller supply the cause:

```ts
const makeError = (options?: { readonly cause?: unknown }) =>
  new SmithersError("INTEGRATION_ERROR", "poll failed", undefined, { cause: options?.cause })
```

The [subclass example](../guides/raise-an-error.md#attach-a-cause-without-an-undefined-key)
uses the same optional cause forwarding in `IntegrationError`.

A supplied cause is stored as given. Non-`Error` causes are kept as-is, and a
cause chain is preserved unchanged. `JSON.stringify(error)` leaves the cause
out, but `util.inspect`, Effect's `Cause.pretty` and Effect's loggers can print
it.

## The redaction contract

`SmithersError` never redacts. It copies `details`, it stores `cause`, and it
inspects neither. The obligation sits with the constructor caller, and it is
the reason this package exists next to integration adapters rather than inside
them.

An adapter must remove credentials before it constructs the error:

- Bot tokens, API keys, and webhook secrets must not appear in the summary, in
  `details`, or in `cause`.
- Provider text is the dangerous case, because a message from `fetch` or the
  platform may quote a URL your code never formatted. Redact provider text
  before attaching it, or use a fixed summary and explicitly safe fields.
- Verification failures must not describe why they failed beyond the fact that
  they did. A signature refusal must not identify which bytes differed,
  because a more specific message is a verification oracle.

The consequence for a caller: `details` from a Smithers integration adapter is
already provider-safe and can go straight into a log. `details` on an error you
constructed yourself is only as safe as you made it.

## Subclasses in TypeScript

A TypeScript subclass sets its own tag after `super(...)` and its prototype
name after the class. A plain `class AdapterError extends SmithersError {}`
inherits `"SmithersError"` for both. To preserve the base constructor signature:

```ts
class AdapterError extends SmithersError {
  declare readonly _tag: "AdapterError"

  constructor(...args: ConstructorParameters<typeof SmithersError>) {
    super(...args)
    this._tag = "AdapterError"
  }
}
AdapterError.prototype.name = "AdapterError"

const error = new AdapterError("INTEGRATION_ERROR", "bad request")
error instanceof AdapterError // true
error instanceof SmithersError // true
error._tag // "AdapterError"
error.name // "AdapterError"
```

## The tag is the name

`SmithersError` is an Effect tagged error. Each class's `_tag` is its own
name, so `Effect.catchTag` routes each adapter's failures to their own handler:

```ts
import { Effect } from "effect"

const recovered = Effect.fail(error).pipe(
  Effect.catchTag("AdapterError", (e) => Effect.succeed(e.summary))
)
Effect.runSync(recovered) // "bad request"
```

A `SmithersError` may be any subclass, so its `_tag` is typed `string`, while a
subclass's is its own name. Catching `"AdapterError"` therefore removes
`AdapterError` from the failure type, and catching `"SmithersError"`
handles base instances and leaves `SmithersError` in it. The `string` tag also
matches every other tag in the same failure type, so handle the base class
first. [The API reference](../api.md#class-smitherserror) shows how.

To handle local base and subclass instances together, use
`Effect.catchIf(isSmithersError, …)`, or in VibeLang match by class:
`x catch (e) => match (e) { when SmithersError: … }`. For errors from another
copy of the package, use
[`hasSmithersErrorShape`](../guides/detect-an-error-across-module-copies.md).

[Raise a SmithersError from an adapter](../guides/raise-an-error.md) shows
`IntegrationError`, the integration package's subclass, and what it adds.

Construction options are readonly: `SmithersErrorOptions.cause` and
`SmithersErrorOptions.includeDocsUrl` cannot be reassigned through the typed
options value. The constructor reads them without modifying the options.
