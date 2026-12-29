/**
 * Internal-slot brand detection for built-in values.
 *
 * `instanceof` and `Symbol.toStringTag` follow a mutable prototype chain and
 * miss values from another realm. The intrinsic operations below read the
 * internal slots instead, so a populated `ArrayBuffer` with a null prototype
 * is still a buffer and a cross-realm `Number` wrapper still unboxes.
 *
 * @since 1.0.0
 */

import { rethrowUnlessMissingSlot } from "./slotFailure.ts"

/**
 * The built-in a value carries internal slots for.
 *
 * `"ArrayBufferView"` covers typed arrays and `DataView`. The wrapper brands
 * (`Number`, `String`, `Boolean`, `BigInt`, `Symbol`) identify boxed
 * primitives whose value `X.prototype.valueOf.call(value)` reads safely.
 *
 * @category models
 * @since 1.0.0
 */
export type NativeBrand =
  | "ArrayBuffer"
  | "ArrayBufferView"
  | "BigInt"
  | "Boolean"
  | "Date"
  | "Error"
  | "Map"
  | "Number"
  | "RegExp"
  | "Set"
  | "SharedArrayBuffer"
  | "String"
  | "Symbol"
  | "WeakMap"
  | "WeakSet"

const getter = (prototype: object, key: string): ((this: unknown) => unknown) | undefined =>
  Object.getOwnPropertyDescriptor(prototype, key)?.get

/**
 * How many slot probes have thrown since this module loaded.
 *
 * A thrown `TypeError` is the only portable way to learn that a slot is
 * absent, and each one costs about a microsecond. Tests read this counter to
 * prove a path stays off the throwing probes.
 *
 * @since 1.0.0
 * @private
 */
export const missedProbes = { count: 0 }

/**
 * The globals a brand reader consults for a built-in some hosts lack.
 *
 * @since 1.0.0
 * @private
 */
export interface OptionalIntrinsics {
  readonly Error?: { readonly isError?: ((value: unknown) => boolean) | undefined } | undefined
  readonly SharedArrayBuffer?: { readonly prototype: object } | undefined
  readonly URL?: { readonly prototype: object } | undefined
}

type Probe = readonly [NativeBrand, (value: object) => unknown]

// Each probe throws a TypeError when its receiver lacks the slot. None runs
// caller code: an intrinsic on a Proxy throws without consulting its traps.
const slotProbes = (sharedBuffer: OptionalIntrinsics["SharedArrayBuffer"]): ReadonlyArray<Probe> => [
  ["Map", (value) => Reflect.apply(Map.prototype.has, value, [value])],
  ["Set", (value) => Reflect.apply(Set.prototype.has, value, [value])],
  ["WeakMap", (value) => Reflect.apply(WeakMap.prototype.has, value, [value])],
  ["WeakSet", (value) => Reflect.apply(WeakSet.prototype.has, value, [value])],
  ["ArrayBuffer", (value) => Reflect.apply(getter(ArrayBuffer.prototype, "byteLength")!, value, [])],
  ...(sharedBuffer === undefined ? [] : [
    [
      "SharedArrayBuffer",
      (value: object) => Reflect.apply(getter(sharedBuffer.prototype, "byteLength")!, value, [])
    ] as const
  ]),
  ["Date", (value) => Reflect.apply(Date.prototype.getTime, value, [])],
  // %RegExp.prototype% answers the `source` getter without having the slot.
  ["RegExp", (value) => {
    if (value === RegExp.prototype) throw new TypeError("RegExp.prototype has no matcher")
    return Reflect.apply(getter(RegExp.prototype, "source")!, value, [])
  }],
  ["Number", (value) => Reflect.apply(Number.prototype.valueOf, value, [])],
  ["String", (value) => Reflect.apply(String.prototype.valueOf, value, [])],
  ["Boolean", (value) => Reflect.apply(Boolean.prototype.valueOf, value, [])],
  ["BigInt", (value) => Reflect.apply(BigInt.prototype.valueOf, value, [])],
  ["Symbol", (value) => Reflect.apply(Symbol.prototype.valueOf, value, [])]
]

const slotPredicates = [
  "isMap",
  "isSet",
  "isWeakMap",
  "isWeakSet",
  "isAnyArrayBuffer",
  "isDate",
  "isRegExp",
  "isBoxedPrimitive"
] as const

/**
 * Whether a value lacks every slot in {@link slotProbes}, answered by a host's
 * `node:util/types` without a thrown error. `undefined` when `types` does not
 * hold every predicate, or one of them misses a real built-in: a wrong "no
 * slots" would serialize that built-in as `{}`.
 */
const slotlessPredicate = (
  intrinsics: OptionalIntrinsics,
  types: unknown
): ((value: object) => boolean) | undefined => {
  if (typeof types !== "object" || types === null) return undefined
  try {
    const [isMap, isSet, isWeakMap, isWeakSet, isAnyArrayBuffer, isDate, isRegExp, isBoxedPrimitive] = slotPredicates
      .map((name) => (types as Record<string, ((value: unknown) => unknown) | undefined>)[name])
    const slotless = (value: object): boolean =>
      !(isMap!(value) || isSet!(value) || isWeakMap!(value) || isWeakSet!(value) || isAnyArrayBuffer!(value)
        || isDate!(value) || isRegExp!(value) || isBoxedPrimitive!(value))
    const builtIns = [
      new Map(),
      new Set(),
      new WeakMap(),
      new WeakSet(),
      new ArrayBuffer(0),
      ...(intrinsics.SharedArrayBuffer === undefined ? [] : [new SharedArrayBuffer(0)]),
      new Date(0),
      /(?:)/,
      ...[0, "", false, 0n, Symbol.iterator].map(Object)
    ]
    return slotless({}) && !builtIns.some(slotless) ? slotless : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether the intrinsic `toString` finds error state, for a host without
 * `Error.isError`. A `Symbol.toStringTag` would replace that answer, so a value
 * that has one is not asked. A Proxy's `has` and `get` traps run.
 */
const hasErrorSlot = (value: object): boolean =>
  !(Symbol.toStringTag in value) && Object.prototype.toString.call(value) === "[object Error]"

/**
 * The brand readers of one host.
 *
 * @since 1.0.0
 * @private
 */
export interface NativeBrands {
  readonly nativeBrand: (value: object) => NativeBrand | undefined
  readonly isNativeUrl: (value: object) => boolean
  readonly slotlessProxy: <T extends object>(target: T, handler: ProxyHandler<T>) => T
  readonly adoptTypePredicates: (types: unknown) => boolean
}

/**
 * Builds the brand readers for a host.
 *
 * A brand is always named by an ECMAScript internal-slot probe. An ordinary
 * object would fail all of them, so once a host has handed over its
 * `node:util/types` those rule it out first. Until then the probes run, and a
 * `WeakSet` negative cache makes each ordinary object pay for them at most once.
 *
 * @param intrinsics - The host's globals. A host without `URL` or
 * `SharedArrayBuffer` has no such brand, and one without `Error.isError`
 * reads an error from its prototype chain or its intrinsic `toString` tag.
 * @since 1.0.0
 * @private
 */
export const makeNativeBrands = (
  intrinsics: OptionalIntrinsics = globalThis as OptionalIntrinsics
): NativeBrands => {
  const probes = slotProbes(intrinsics.SharedArrayBuffer)
  let slotless: ((value: object) => boolean) | undefined
  const isError = intrinsics.Error?.isError
  const url = intrinsics.URL
  const urlHref = url === undefined ? undefined : getter(url.prototype, "href")
  // Internal slots cannot be added to an existing object. Remember negative
  // probes weakly so repeated digests do not pay for them again.
  const unbranded = new WeakSet<object>()
  const notUrl = new WeakSet<object>()

  const probed = (value: object): NativeBrand | undefined => {
    for (const [brand, probe] of probes) {
      try {
        probe(value)
        return brand
      } catch (cause) {
        rethrowUnlessMissingSlot(cause)
        missedProbes.count += 1
      }
    }
    unbranded.add(value)
    return undefined
  }

  return {
    nativeBrand: (value) => {
      if (unbranded.has(value)) return undefined
      if (ArrayBuffer.isView(value)) return "ArrayBufferView"
      if (isError === undefined ? value instanceof Error || hasErrorSlot(value) : isError(value)) return "Error"
      return slotless?.(value) === true ? undefined : probed(value)
    },
    isNativeUrl: (value) => {
      if (urlHref === undefined || notUrl.has(value)) return false
      try {
        Reflect.apply(urlHref, value, [])
        return true
      } catch (cause) {
        rethrowUnlessMissingSlot(cause)
        missedProbes.count += 1
        notUrl.add(value)
        return false
      }
    },
    slotlessProxy: (target, handler) => {
      const proxy = new Proxy(target, handler)
      unbranded.add(proxy)
      notUrl.add(proxy)
      return proxy
    },
    adoptTypePredicates: (types) => {
      const adopted = slotlessPredicate(intrinsics, types)
      slotless ??= adopted
      return adopted !== undefined
    }
  }
}

const host = makeNativeBrands()

/**
 * Reads which built-in `value` is from its internal slots.
 *
 * The answer ignores the prototype chain and `Symbol.toStringTag`, works
 * across realms, and runs no caller code. A Proxy has no slots of its own and
 * reports `undefined`. Failures other than a missing-slot `TypeError`, such
 * as stack exhaustion, propagate and are not cached.
 *
 * Each slot an object lacks costs one caught `TypeError`, paid once per object.
 * After {@link adoptTypePredicates} an ordinary object costs none.
 *
 * @param value - Any object or function.
 * @returns The built-in brand, or `undefined` for an ordinary object.
 * @category guards
 * @since 1.0.0
 */
export const nativeBrand: (value: object) => NativeBrand | undefined = host.nativeBrand

/**
 * Whether `value` carries the internal state of a `URL`.
 *
 * `URL` has no non-throwing slot predicate on any host, so this is kept out
 * of {@link nativeBrand}: an object that is not a `URL` costs one caught
 * `TypeError`, paid once per object. The answer ignores the prototype chain,
 * so a `URL` whose prototype was replaced with `null` is still a `URL`. A
 * Proxy reports `false`, and so does every value on a host without `URL`.
 *
 * @param value - Any object or function.
 * @returns `true` only for a real `URL` instance.
 * @category guards
 * @since 1.0.0
 */
export const isNativeUrl: (value: object) => boolean = host.isNativeUrl

/**
 * Creates a Proxy and records that it has no internal slots.
 *
 * A Proxy never has slots of its own, whatever its target, so
 * {@link nativeBrand} and {@link isNativeUrl} answer for it without probing.
 * Use it for a view that is canonicalized once per source object, where the
 * portable probes would otherwise run for the source and again for its view.
 *
 * @param target - The Proxy target.
 * @param handler - The Proxy handler.
 * @returns `new Proxy(target, handler)`.
 * @category constructors
 * @since 1.0.0
 */
export const slotlessProxy: <T extends object>(target: T, handler: ProxyHandler<T>) => T = host.slotlessProxy

/**
 * Hands over a host's `node:util/types`, so {@link nativeBrand} rules out an
 * ordinary object without a thrown error.
 *
 * This package binds no host, so a package that may reach one calls this. The
 * predicates are first checked against one real value of every built-in, and
 * refused when any is missing or wrong. They change what an answer costs and
 * never the answer, so the call is safe at any time and from several packages.
 *
 * @param types - The host's `node:util/types` module, or `undefined`.
 * @returns `true` when the predicates are complete and correct.
 * @category configuration
 * @since 1.0.0
 */
export const adoptTypePredicates: (types: unknown) => boolean = host.adoptTypePredicates
