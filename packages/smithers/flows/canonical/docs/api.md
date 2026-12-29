---
title: "API reference"
description: "Canonical JSON serialization, schema and errors, collection sorting, bounded JSON admission, and the shared record guard."
---

The package provides canonical serialization, its schema and errors, collection sorting for durable identity, bounded JSON admission, and an array-excluding record guard.

```ts
import {
  adoptTypePredicates,
  Canonical,
  CanonicalError,
  canonicalize,
  isNativeUrl,
  nativeBrand,
  slotlessProxy,
  sortCollections
} from "@smthrs/canonical"
import type { CanonicalErrorCode, NativeBrand } from "@smthrs/canonical"
```

The schema is also importable as `@smthrs/canonical/Canonical`. The shape guard is importable as `@smthrs/canonical/Record`. Private paths `@smthrs/canonical/internal/*` and `@smthrs/canonical/*/index` are
blocked in the export map.

`@smthrs/canonical/Serializer` exports the same `canonicalize`, `CanonicalError`,
`CanonicalErrorCode`, `nativeBrand`, `NativeBrand`, `isNativeUrl`, `slotlessProxy` and `adoptTypePredicates` without loading Effect. Wire contracts can use that
entry point while retaining identical canonical bytes and error identities.

The behavior every entry below shares is on
[The serialization contract](./serialization.md).
[RFC 8785](https://www.rfc-editor.org/rfc/rfc8785.html) is the normative format
specification.

## canonicalize

```ts
const canonicalize: (input: unknown, options?: { readonly loneSurrogates?: "escape" }) => string
```

Serializes a value into an RFC 8785 canonical JSON document by default.
The optional `loneSurrogates: "escape"` policy preserves unpaired UTF-16 code
units as JSON escapes for legacy sorted-JSON formats. That mode is not RFC 8785
and must not be used where strict canonical bytes are required.

| Parameter | Type      | Meaning                                                                                       |
| --------- | --------- | --------------------------------------------------------------------------------------------- |
| `input`   | `unknown` | Any JavaScript value. `JSON.stringify` semantics reduce it to JSON data before serialization. |

**Returns** the canonical document as a plain `string`. It is always valid JSON
text. In the default strict mode, canonicalizing its parse returns the same string.

**Throws** a [`CanonicalError`](#canonicalerror) when the value has no
canonical form. The error names the failure with a stable
[code](#canonicalerrorcode) and the JSON-style path of the offending value.

```ts
canonicalize({ flowId: "build", input: { target: "web-app", clean: false } })
// => '{"flowId":"build","input":{"clean":false,"target":"web-app"}}'
```

## Canonical

```ts
const Canonical: Schema.decodeTo<
  Schema.brand<Schema.String, "@smthrs/canonical/Canonical">,
  Schema.Unknown,
  never,
  never
>
```

The same serialization as an [`effect/Schema`](https://effect.website) codec,
built against Effect 4: the package declares `effect@4.1.1` as a peer
dependency.

**Decoding** takes any value, canonicalizes it, and returns the document
branded. The serializer guarantees valid JSON, so decoding does not parse its
output again. A value with no canonical form fails with a `Schema.SchemaError`
whose message carries the same `code: detail at path` text `canonicalize`
would have thrown.

**Encoding** takes a canonical document and parses it back into a plain JSON
value. The round trip is lossy exactly where JSON is lossy: a `Date` comes back
as a string, and a member dropped for being `undefined` does not return. The
brand guarantees canonical form on the typed path. An unknown-string encode
(`Schema.encodeUnknownSync` or `Schema.encodeUnknownEffect`) validates the
text: a string that does not parse fails with a `Schema.SchemaError` whose
message starts with `canonical_malformed:`, never a raw `SyntaxError`.

```ts
import * as Schema from "effect/Schema"

const document = Schema.decodeUnknownSync(Canonical)({ b: 2, a: 1 })
// => '{"a":1,"b":2}'

Schema.encodeUnknownSync(Canonical)(document)
// => { a: 1, b: 2 }
```

Pass `{ reportInput: false }` to suppress Schema input rendering only. It does
not redact the custom issue message, which includes the path and any original
getter or `toJSON` exception text. See
[Canonicalize inside an Effect pipeline](./guides/use-the-schema.md).

## Canonical (type)

```ts
type Canonical = typeof Canonical.Type
// string & Brand<"@smthrs/canonical/Canonical">
```

A canonical JSON document. The brand is obtainable only by decoding through the
`Canonical` schema, so a string that merely looks like JSON cannot be passed
where a canonical document is required.

## CanonicalError

```ts
class CanonicalError extends TypeError {
  readonly code: CanonicalErrorCode
  readonly path: string
  constructor(code: CanonicalErrorCode, detail: string, path: string, options?: ErrorOptions)
}
```

A stable, located canonicalization failure, thrown by `canonicalize`.

| Member    | Type                 | Meaning                                                                                            |
| --------- | -------------------- | -------------------------------------------------------------------------------------------------- |
| `name`    | `string`             | Always `"CanonicalError"`.                                                                         |
| `code`    | `CanonicalErrorCode` | The stable failure identifier. Safe to branch on and to log.                                       |
| `path`    | `string`             | The JSON-style path of the offending value. Member names are caller-supplied and may be sensitive. |
| `message` | `string`             | `` `${code}: ${detail} at ${path}` ``.                                                             |
| `cause`   | `unknown`            | The original error, for `canonical_tojson_threw` and `canonical_getter_threw`. Absent otherwise.   |

Report only the stable `code` by default. Treat every path segment, `message`,
and `cause` text as caller-controlled and potentially sensitive. Member names
can contain tokens or emails, and callback exception text is copied into
`message`. `reportInput: false` affects Schema input rendering only; it does
not sanitize a `CanonicalError`. Allowlist or redact diagnostics before they
cross a log or RPC boundary. See
[Limit diagnostic disclosure](./guides/use-the-schema.md#limit-diagnostic-disclosure).

Path grammar:

| Segment     | Meaning                                                     |
| ----------- | ----------------------------------------------------------- |
| `$`         | The root value.                                             |
| `.name`     | A member whose name matches `/^[A-Za-z_$][A-Za-z0-9_$]*$/`. |
| `["name"]`  | Any other member, with the name JSON-quoted.                |
| `[0]`       | An array index.                                             |
| `.toJSON()` | A step into the result of a `toJSON` method.                |

```ts
try {
  canonicalize({ input: { tags: new Set(["release"]) } })
} catch (error) {
  if (error instanceof CanonicalError) {
    error.code // "canonical_unsupported_value"
    error.path // "$.input.tags"
  }
}
```

## CanonicalErrorCode

```ts
type CanonicalErrorCode =
  | "canonical_bigint"
  | "canonical_circular"
  | "canonical_depth_exceeded"
  | "canonical_getter_threw"
  | "canonical_lone_surrogate"
  | "canonical_nan"
  | "canonical_non_finite"
  | "canonical_tojson_threw"
  | "canonical_unsupported_value"
```

The nine stable failure identifiers. They are part of the package's public
contract: a consumer may branch on them, and they do not change with a value's
shape or a host's runtime.

| Code                          | Raised when                                                                                                                                                                                                                                                             |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canonical_bigint`            | A `bigint`, boxed or not, reaches the serializer.                                                                                                                                                                                                                       |
| `canonical_circular`          | A value is an ancestor of itself. Sharing without a cycle is allowed.                                                                                                                                                                                                   |
| `canonical_depth_exceeded`    | Nesting passes 10,000 levels below the root. The detail names both numbers.                                                                                                                                                                                             |
| `canonical_getter_threw`      | Reading a property threw: an accessor, a proxy `get`, `ownKeys`, or `getPrototypeOf` trap, or a proxied array's `length`. The original error is `cause`.                                                                                                                |
| `canonical_lone_surrogate`    | A member name or a string value carries an unpaired surrogate. The detail says `key` or `value`.                                                                                                                                                                        |
| `canonical_nan`               | A number is `NaN`.                                                                                                                                                                                                                                                      |
| `canonical_non_finite`        | A number is `Infinity` or `-Infinity`. The detail names which.                                                                                                                                                                                                          |
| `canonical_tojson_threw`      | A `toJSON` method threw. The original error is `cause`.                                                                                                                                                                                                                 |
| `canonical_unsupported_value` | A lossy built-in or class instance (`Map`, `Set`, `WeakMap`, `WeakSet`, `ArrayBuffer`, a typed array, `RegExp`, an `Error` subclass, any non-plain object), or a root value that is `undefined`, a function, or a symbol. The detail names the constructor or the type. |

Each code, with its cause and its fix, is in
[Troubleshooting](./troubleshooting.md).

An array length above `4,294,967,295` also fails with
`canonical_unsupported_value` before allocation. Constructor names in refusal
details must be nonempty strings and are capped at 1,024 code units; other
name values use a fixed type label without coercion.

## nativeBrand

```ts
const nativeBrand: (value: object) => NativeBrand | undefined
```

`nativeBrand(value)` names the built-in whose internal slots `value` carries:
`Map`, `Set`, `WeakMap`, `WeakSet`, `ArrayBuffer`, `SharedArrayBuffer`,
`ArrayBufferView` (a typed array or `DataView`), `Date`, `RegExp`, `Error`, or
a wrapper (`Number`, `String`, `Boolean`, `BigInt`, `Symbol`). It returns
`undefined` for an ordinary object or a Proxy. The answer ignores the
prototype chain and `Symbol.toStringTag`, works across realms, and runs no
caller code. `canonicalize` uses it, so a populated `ArrayBuffer` with a null
prototype is refused rather than serialized as `{}`, and a wrapper from another
realm unboxes. Use it when another serializer must make the same decision.

```ts
nativeBrand(Object.setPrototypeOf(new ArrayBuffer(4), null)) // "ArrayBuffer"
nativeBrand(Object.create(Number.prototype)) // undefined
```

Each slot an object lacks costs one caught `TypeError`, paid once per object.
After `adoptTypePredicates` an ordinary object costs none.

## adoptTypePredicates

```ts
const adoptTypePredicates: (types: unknown) => boolean
```

`adoptTypePredicates(types)` hands over a host's `node:util/types`, which makes
`canonicalize` about 40 times faster on objects it has not seen. This package
binds no host, so it cannot fetch the module itself. `@smthrs/engine-store`
calls it on Node, Bun and Cloudflare Workers. A program that uses
`@smthrs/canonical` alone calls it once:

```ts
import * as types from "node:util/types"

adoptTypePredicates(types) // true
```

It returns `false` and keeps the portable probes when a predicate is missing or
wrong about a real built-in. It never changes canonical bytes.

## isNativeUrl

```ts
const isNativeUrl: (value: object) => boolean
```

`isNativeUrl(value)` is `true` only for a real `URL`, whatever its prototype.
A `URL` keeps its address in internal slots and has no own keys, so one whose
prototype was replaced has no `toJSON` and would serialize as `{}`.
`canonicalize` refuses such a value as `canonical_unsupported_value: URL`; an
ordinary `URL` still serializes through its `toJSON`.

No host has a non-throwing `URL` predicate, so this check is separate from
`nativeBrand`: an object that is not a `URL` costs one caught `TypeError`, once.
`canonicalize` therefore runs it only for a record with no own enumerable keys
or with a `null` prototype. A `URL` moved onto `Object.prototype` and then
given own enumerable keys is not detected.

```ts
isNativeUrl(Object.setPrototypeOf(new URL("https://example.com/a"), null)) // true
isNativeUrl({}) // false
```

## slotlessProxy

```ts
const slotlessProxy: <T extends object>(target: T, handler: ProxyHandler<T>) => T
```

Returns `new Proxy(target, handler)` and records that it has no internal
slots, so `nativeBrand` and `isNativeUrl` answer for it without probing. A
Proxy never has slots, whatever its target. Use it for a view that stands in
for a value during canonicalization, so a host without slot predicates probes
the value once and not its view as well.

## sortCollections

```ts
const sortCollections: <A>(value: A) => A
```

Copies a value with every `Set`'s entries and every `Map`'s entries in sorted
order, at every depth. `Schema.ReadonlySet` and `Schema.ReadonlyMap` encode in
insertion order and `Canonical` keeps array order, so equal sets would
otherwise hash differently. Durable identity (VIP-44) runs it before the
payload codec: sort, `Schema.toCodecJson`, `Canonical`, SHA-256.

- Entries are ordered by a stable text rank of their sorted value, compared in
  UTF-16 code units. A `Map` orders by key, then by value.
- Arrays keep their order. Object keys are left to `Canonical`.
- It walks the value, not a Schema. It visits every own data property,
  enumerable or not, and a copy keeps its prototype, descriptors, and frozen,
  sealed or non-extensible state. Private `#fields` and internal slots are
  unreachable: a class that keeps a collection there orders it in its own
  encoder.
- It copies only objects that reach a collection; everything else keeps its
  reference. Cycles and shared references survive. Accessors are never
  invoked. The input is never mutated.
- An object it cannot inspect, such as a revoked proxy, is a leaf and ranks
  before symbols and `null`, and after the other inspectable values. The
  one error it lets through is a
  `RangeError` raised while it inspects an object: that is the engine
  reporting an exhausted call stack or an over-long string, so it never
  becomes a rank.
- It keeps its own stack. Nesting depth is bounded by memory, not by the
  runtime's call stack, so every runtime sorts a deep value the same way.
- An object on no cycle is ranked once however often it is shared, so a chain
  of shared references costs its objects, not its expanded tree. Inside a
  cycle, a shared object is ranked once for each path that reaches it.
- Boxed `Number`, `String`, `Boolean`, and `BigInt` ranks include their
  internal primitive slot alongside their own data properties, ignoring
  overridden coercion methods when reading the slot. This corrects
  insertion-dependent identities for boxed collection entries; identities
  containing distinct boxed entries can change from earlier versions.
- Object member ranks read own data properties only. Elements that differ only behind
  accessors or private fields rank equal and keep their insertion order, and
  a copied class instance has its prototype and own properties but not its
  private fields. Keep the data a payload is identified by in own data
  properties.
- Ranks read every own data property, including ones a codec drops, such as
  a struct's excess properties. Two sets whose elements encode equal but carry
  different dropped properties can order differently; strip excess
  properties before hashing.

```ts
import { sortCollections } from "@smthrs/canonical"

const order = sortCollections({ tags: new Set(["b", "a"]), steps: ["b", "a"] })
const tags = [...order.tags] // ["a", "b"]; order.steps stays ["b", "a"]
```

## isRecord

`isRecord(value)` accepts non-null objects and excludes arrays. It preserves member types for typed JSON-like values. It does not read properties or validate their contents, and accepts class instances; use `canonicalize` or a schema when validating serialization. Import it from the package root or `@smthrs/canonical/Record`.

## BoundedJson

`BoundedJson.admit(input, limits)` copies inert JSON without calling getters or
`toJSON`. A Proxy's `ownKeys`, `getOwnPropertyDescriptor`, and
`getPrototypeOf` traps still run, so admission bounds parsed or otherwise inert
data, not a live Proxy from untrusted code. A success carries `{ ok: true, value, bytes }`; a refusal carries
`{ ok: false, code, complaint, path }`. `path` contains property names and array
indices, so callers should allowlist or redact sensitive segments before
reporting it, then bound its length. A length cap does not remove secrets.

The required limits are `maxDepth`, `maxNodes`, and `maxMembers` (per array or
object). Optional `maxTotalMembers` bounds members across the whole tree.
`maxBytes`, `maxStringBytes`, and `maxKeyBytes` bound the encoded JSON bytes,
including quotes and escapes. The snapshot is deeply frozen; objects have null
prototypes. Sparse arrays, accessors, enumerable symbols, non-plain objects,
cycles, non-JSON values, and malformed Unicode are refused.

Object descriptor collection checks member limits before buffering each
additional enumerable property. It also refuses when the minimum node or encoded
byte cost of the members seen exceeds the remaining budget. `Reflect.ownKeys`
still enumerates and materializes all own keys before these checks; skipped
non-enumerable properties still require descriptor inspection. Bound raw input
size outside admission to constrain that work.

`BoundedJson.encodedStringBytes(value, maximum?)` counts a JSON string's UTF-8
bytes without allocating its encoded copy, or returns `undefined` for malformed
or oversized text. It counts the short control escapes exactly.

Import the namespace from the package root or `@smthrs/canonical/BoundedJson`.
Admission is a separate boundary from canonical serialization and does not alter
`canonicalize`'s handling of values or its output bytes.

### Ordinary admission options

`admit(input, limits, { preflightObjects: false })` disables the early minimum
node and byte checks during object descriptor collection. The final limits still
apply, but a child refusal can be reported before the enclosing budget refusal.
The default is `true`; member bounds remain active in either mode.
Ordinary admission permits shared references and copies each occurrence, ignores
hidden properties, and counts depth as edges from the root (root depth zero).
Refusal paths are arrays of string segments, including stringified array indices.

### Strict admission

`BoundedJson.admitStrict(input, limits, options?)` returns `{ ok: true, value }`
or `{ ok: false, path, complaint }`. Its path is a JSON-style string beginning
with `$`; it does not return the ordinary result's byte count or issue code.
All six `StrictLimits` fields are required: `maxBytes`, `maxDepth`, `maxMembers`,
`maxNodes`, `maxStringBytes`, and `maxKeyBytes`. Depth counts containers, so
`maxDepth: 1` accepts a root container with primitive children. `maxMembers`
bounds the cumulative number of members across the tree as well as each
container. Use nonnegative finite integer limits.

Strict admission rejects shared object references, hidden members, symbol keys,
nonordinary arrays, and the record keys `__proto__`, `constructor`, and
`prototype`, in addition to ordinary admission's refusals. Both plain and
null-prototype input records are accepted. The default copies are frozen,
null-prototype records and ordinary arrays.

| Option            | Behavior                                                                                                                                                                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ordinaryRecords` | Produce frozen records with `Object.prototype` instead of null prototypes. Reserved input keys remain refused.                                                                                                                                      |
| `boundedText`     | Reject overlong UTF-16 text before scanning its encoded bytes. Malformed or oversized key diagnostics use `[key:0]`, `[key:1]`, etc., instead of copying the offending key. Other paths, including reserved-key refusals, still contain input keys. |
| `onContainer`     | Receive each detached, frozen container in child-before-parent order. Earlier callbacks can run even if a later member refuses the whole tree. A thrown callback becomes an inspection refusal.                                                     |
| `native`          | Handle a nonordinary, non-array object as a leaf by returning `{ value, bytes }`, or return `undefined` to refuse it. The byte size must be a nonnegative safe integer and fit the total budget.                                                    |

`native` is a trusted extension: admission neither validates nor copies nor
freezes the returned value. The adapter must provide the promised detached
representation and accurate encoded size. It is still subject to node, depth,
and repeated-reference checks. Proxy inspection runs before the adapter; thrown
adapter errors become inspection refusals.

```ts
import { BoundedJson } from "@smthrs/canonical"

const containers: Array<unknown> = []
const admitted = BoundedJson.admitStrict({ tags: ["release"] }, {
  maxBytes: 64,
  maxDepth: 2,
  maxMembers: 2,
  maxNodes: 3,
  maxStringBytes: 16,
  maxKeyBytes: 16
}, {
  ordinaryRecords: true,
  onContainer: (value) => containers.push(value)
})
// admitted.ok === true; containers contains the tags array, then the record.
```

| Export          | Contract                                                                                                                                                                                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Limits`        | Required `maxDepth`, `maxMembers`, `maxNodes`; optional `maxBytes`, `maxTotalMembers`, `maxStringBytes`, `maxKeyBytes`. Bounds apply to depth, per-container and cumulative members, nodes, and UTF-8 lengths.                                                                          |
| `Json`          | Recursive detached JSON type: null, boolean, finite admitted number, string, readonly JSON array or string-keyed JSON record.                                                                                                                                                           |
| `IssueCode`     | Refusal union: `depth`, `nodes`, `bytes`, `number`, `string`, `value`, `cycle`, `arrayLength`, `arrayMember`, `arrayExtra`, `members`, `object`, `symbol`, `accessor`, `key`, `inspection`.                                                                                             |
| `StrictOptions` | Optional `ordinaryRecords`, `boundedText`, `onContainer(copy)` postorder callback and trusted `native(object)` leaf adapter returning `{ value, bytes }` or undefined. Callback exceptions become inspection refusals; native leaves are neither copied nor frozen nor validated again. |

## ReadonlyMap.make

Import `make` from `@smthrs/canonical/ReadonlyMap`; it is not a root export.
`make<K, V>(entries?: Iterable<readonly [K, V]>): ReadonlyMap<K, V>` copies the
entries into a private map and returns a frozen facade with `size`, `get`,
`has`, `forEach`, `entries`, `keys`, `values`, and iteration. Duplicate keys use
the last value, retaining their first insertion position. No mutation methods
are exposed. `forEach` receives the facade as its third argument and honors
`thisArg`. Entry values and keys themselves are not copied or frozen. Invalid
iterables propagate the native `Map` construction error.

```ts
import { make } from "@smthrs/canonical/ReadonlyMap"

const registry = make([["build", { enabled: true }]] as const)
registry.get("build")?.enabled // true
const names = [...registry.keys()] // ["build"]
```

## IssuePath.firstPath

Import `firstPath` from `@smthrs/canonical/IssuePath`; it is not a root export.
`firstPath(error: Schema.SchemaError): string` follows the first issue branch
and renders its field path without rendering the rejected value. Identifiers
use dot notation, other string keys use JSON-quoted brackets, and numeric
indices use brackets. A root rejection returns `$`. Traversal stops after 64
issue wrappers, returning the path collected so far; this does not bound the
length of a key or the resulting string. Paths still contain caller-supplied
keys and need redaction where those keys are sensitive.

```ts
import { firstPath } from "@smthrs/canonical/IssuePath"
import * as Schema from "effect/Schema"

let rejectedPath = "$"
try {
  Schema.decodeUnknownSync(Schema.Struct({ count: Schema.Number }))({ count: "invalid" })
} catch (error) {
  if (!Schema.isSchemaError(error)) throw error
  rejectedPath = firstPath(error)
}
// rejectedPath === "$.count"
```
