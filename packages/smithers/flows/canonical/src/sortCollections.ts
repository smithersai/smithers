/**
 * Order-free collections for durable identity (VIP-44).
 *
 * `Schema.ReadonlySet` and `Schema.ReadonlyMap` encode in insertion order, and
 * {@link Canonical} sorts object keys but keeps array order, so two equal sets
 * inserted in different orders hash differently. {@link sortCollections} runs
 * before encoding and removes that difference.
 *
 * @since 1.0.0
 */

import { type NativeBrand, nativeBrand } from "./internal/nativeBrand.ts"

/**
 * The built-in an object is, read from its internal slots, so a `Set` or a
 * `Date` made in another realm is the same thing as a local one. `instanceof`
 * would compare against this realm's constructors and miss it.
 *
 * A record or an array is answered from its prototype alone. Almost every
 * walked object is one, and on a host without slot predicates each of them
 * would otherwise pay for a failed probe of every slot.
 */
const brandOf = (value: object): NativeBrand | undefined => {
  if (Array.isArray(value)) return undefined
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null ? undefined : nativeBrand(value)
}

const slottedBrands: ReadonlySet<NativeBrand | undefined> = new Set<NativeBrand>([
  "ArrayBuffer",
  "ArrayBufferView",
  "Date",
  "RegExp",
  "WeakMap",
  "WeakSet"
])

/**
 * Objects whose state lives in internal slots. Copying one through its
 * prototype would lose the slot, and none of them can hold a collection, so
 * the walk treats them as leaves.
 */
const isSlotted = (value: object, brand: NativeBrand | undefined): boolean =>
  slottedBrands.has(brand)
  || value instanceof Promise
  || (typeof URL === "function" && value instanceof URL)

// The intrinsic iteration reads the collection's slots directly. A
// collection's own `Symbol.iterator` could belong to another realm or to a
// subclass, and following it would run caller code.
const setEntries = (value: object, out: Array<unknown>): void => {
  Reflect.apply(Set.prototype.forEach, value, [(entry: unknown) => out.push(entry)])
}

const mapEntries = (value: object, out: Array<unknown>): void => {
  Reflect.apply(Map.prototype.forEach, value, [(entry: unknown, key: unknown) => out.push(key, entry)])
}

const isObject = (value: unknown): value is object =>
  (typeof value === "object" && value !== null) || typeof value === "function"

/**
 * The rank of an object whose inspection threw, such as a revoked proxy. A
 * `RangeError` is the engine's report of an exhausted call stack or an
 * over-long string, which says nothing about the object, so it is rethrown
 * and never becomes a rank.
 */
const uninspectable = (error: unknown): "x" => {
  if (error instanceof RangeError) throw error
  return "x"
}

/** The values one walked object refers to: its own data properties, then its entries. */
const children = (value: object, brand: NativeBrand | undefined): Array<unknown> => {
  if (typeof value === "function" || isSlotted(value, brand)) return []
  const out: Array<unknown> = []
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key)!
    if ("value" in descriptor) out.push(descriptor.value)
  }
  if (brand === "Set") setEntries(value, out)
  else if (brand === "Map") mapEntries(value, out)
  return out
}

/**
 * Every object that reaches a `Set` or a `Map`, including the collections
 * themselves. Propagating over reverse edges keeps cycles and shared
 * references exact: an object is copied only when something below it changes.
 */
const dirtyObjects = (root: unknown): Set<object> => {
  const parents = new Map<object, Array<object>>()
  const pending: Array<object> = []
  const dirty = new Set<object>()
  if (isObject(root)) {
    parents.set(root, [])
    pending.push(root)
  }
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    let kids: Array<unknown>
    try {
      const brand = typeof next === "function" ? undefined : brandOf(next)
      kids = children(next, brand)
      if (brand === "Set" || brand === "Map") dirty.add(next)
    } catch (error) {
      // An object that cannot be inspected, such as a revoked proxy, is a leaf.
      uninspectable(error)
      kids = []
    }
    for (const child of kids) {
      if (!isObject(child)) continue
      const known = parents.get(child)
      if (known === undefined) {
        parents.set(child, [next])
        pending.push(child)
      } else {
        known.push(next)
      }
    }
  }
  const spread = [...dirty]
  for (let next = spread.pop(); next !== undefined; next = spread.pop()) {
    for (const parent of parents.get(next)!) {
      if (!dirty.has(parent)) {
        dirty.add(parent)
        spread.push(parent)
      }
    }
  }
  return dirty
}

const constructorName = (prototype: object | null): string => {
  if (prototype === null) return ""
  const descriptor = Reflect.getOwnPropertyDescriptor(prototype, "constructor")
  return descriptor !== undefined && "value" in descriptor && typeof descriptor.value === "function"
    ? String(descriptor.value.name)
    : ""
}

const compareText = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0

/**
 * A stable text rank of a sorted value. Strings are JSON-quoted and every
 * container is tagged and delimited, so distinct data never shares a rank.
 * Object members are ranked under their own string keys, enumerable or not, in
 * UTF-16 code-unit order; an accessor ranks as `get` without being invoked.
 * A back edge to an enclosing object ranks as its distance.
 *
 * A rank is its text, or a node whose parts spell that text in order. A node
 * shares the ranks of the objects below it instead of repeating their text,
 * so a deep value or one with shared references takes space in proportion to
 * its objects, not to its expanded tree.
 */
type Rank = string | RankNode

interface RankNode {
  /** Unique per distinct text among the nodes of one {@link ranker}. */
  readonly id: number
  /** Never empty, and no part is the empty string. */
  readonly parts: ReadonlyArray<Rank>
}

/** A rank at most this long is kept as text and spliced into its parent's. */
const inlineLimit = 1024

/** The rank of a value that holds no other value, or `undefined` for an object. */
const leafRank = (value: unknown): string | undefined => {
  switch (typeof value) {
    case "string":
      return `s${JSON.stringify(value)}`
    case "number":
      // `String(-0)` is "0": codecs encode -0 as 0, so it must not order apart.
      return `n${value}`
    case "bigint":
      return `b${value}`
    case "boolean":
      return value ? "t" : "f"
    case "undefined":
      return "u"
    case "symbol":
      return `y${JSON.stringify(value.description ?? "")}`
    case "function":
      try {
        return `F${JSON.stringify(value.name)}`
      } catch (error) {
        return uninspectable(error)
      }
    default:
      return value === null ? "z" : undefined
  }
}

/**
 * One object's own part of its rank: `texts[0]`, then for each child its rank
 * followed by the next text. Leaf members are already spliced into the texts.
 */
interface Shape {
  readonly texts: Array<string>
  readonly children: Array<object>
}

/** The rank of a slotted leaf, or the shape of an object that holds values. */
const shapeOf = (object: object): string | Shape => {
  // A wrapper prototype or a proxy has no primitive slot and so no brand. Its
  // own data still ranks normally.
  const brand = brandOf(object)
  let primitive = ""
  if (brand === "Number") primitive = leafRank(Number.prototype.valueOf.call(object))!
  else if (brand === "String") primitive = leafRank(String.prototype.valueOf.call(object))!
  else if (brand === "Boolean") primitive = leafRank(Boolean.prototype.valueOf.call(object))!
  else if (brand === "BigInt") primitive = leafRank(BigInt.prototype.valueOf.call(object))!
  if (brand === "Date") return `d${Date.prototype.getTime.call(object)}`
  if (brand === "RegExp") {
    const pattern = object as RegExp
    return `r${JSON.stringify(pattern.source)}${JSON.stringify(pattern.flags)}`
  }
  if (typeof URL === "function" && object instanceof URL) return `l${JSON.stringify(object.href)}`
  if (ArrayBuffer.isView(object)) {
    const bytes = new Uint8Array(object.buffer, object.byteOffset, object.byteLength)
    return `v${JSON.stringify(object.constructor.name)}[${bytes.join(",")}]`
  }
  if (brand === "ArrayBuffer") return `a[${new Uint8Array(object as ArrayBuffer).join(",")}]`
  const texts: Array<string> = []
  const children: Array<object> = []
  let text = `o${JSON.stringify(constructorName(Object.getPrototypeOf(object)))}${primitive}`
  const add = (value: unknown): void => {
    const leaf = leafRank(value)
    if (leaf === undefined) {
      texts.push(text)
      children.push(value as object)
      text = ""
    } else {
      text += leaf
    }
  }
  let separator = ""
  const entries: Array<unknown> = []
  if (brand === "Set") {
    setEntries(object, entries)
    text += "S["
    for (const entry of entries) {
      text += separator
      add(entry)
      separator = ","
    }
    text += "]"
  } else if (brand === "Map") {
    mapEntries(object, entries)
    text += "M["
    for (let index = 0; index < entries.length; index += 2) {
      text += separator
      add(entries[index])
      text += ":"
      add(entries[index + 1])
      separator = ","
    }
    text += "]"
  }
  text += "{"
  separator = ""
  const keys = Reflect.ownKeys(object).filter((key): key is string => typeof key === "string").sort(compareText)
  for (const key of keys) {
    const descriptor = Reflect.getOwnPropertyDescriptor(object, key)!
    text += `${separator}${JSON.stringify(key)}:`
    if ("value" in descriptor) add(descriptor.value)
    else text += "get"
    separator = ","
  }
  texts.push(`${text}}`)
  return { texts, children }
}

/** An object whose members are being ranked. */
interface RankFrame extends Shape {
  readonly object: object
  /** How many children are ranked. */
  index: number
  /** The rank so far: finished parts, then the text still growing. */
  readonly parts: Array<Rank>
  text: string
  /**
   * The shallowest enclosing object a back edge below this one points at, as
   * its index on the stack; `Infinity` when there is none, and -1 when the
   * rank read a copy that is still being filled.
   */
  lowest: number
}

/**
 * Ranks values with an explicit stack, so depth is bounded by memory, not by
 * the call stack. `building` holds the copies that are not filled yet.
 *
 * The rank of an object is remembered unless a back edge below it points at
 * it or above it, or it read an unfilled copy: only then does the rank depend
 * on where the walk met the object. An object on no cycle is therefore ranked
 * once however many times it is shared.
 */
const ranker = (building: ReadonlySet<object>): (value: unknown) => Rank => {
  const known = new Map<object, Rank>()
  const nodes = new Map<string, RankNode>()

  /** One node per distinct text, so equal subtrees compare by reference. */
  const node = (parts: ReadonlyArray<Rank>): RankNode => {
    // Rank text holds no raw control character, so U+0000 marks a child unambiguously.
    const key = parts.map((part) => typeof part === "string" ? part : `\u0000${part.id}\u0000`).join("")
    const existing = nodes.get(key)
    if (existing !== undefined) return existing
    const made: RankNode = { id: nodes.size, parts }
    nodes.set(key, made)
    return made
  }

  return (root) => {
    const leaf = leafRank(root)
    if (leaf !== undefined) return leaf
    const frames: Array<RankFrame> = []
    const onPath = new Map<object, number>()

    /** The rank of `object` when no walk is needed; otherwise starts its walk. */
    const enter = (object: object): Rank | undefined => {
      const back = onPath.get(object)
      if (back !== undefined) {
        const parent = frames[frames.length - 1]!
        parent.lowest = Math.min(parent.lowest, back)
        return `^${frames.length - back}`
      }
      const remembered = known.get(object)
      if (remembered !== undefined) return remembered
      let shape: string | Shape
      try {
        shape = shapeOf(object)
      } catch (error) {
        // An object that cannot be inspected, such as a revoked proxy, has no rank.
        shape = uninspectable(error)
      }
      if (typeof shape === "string") return shape
      onPath.set(object, frames.length)
      frames.push({
        object,
        texts: shape.texts,
        children: shape.children,
        index: 0,
        parts: [],
        text: shape.texts[0]!,
        lowest: building.has(object) ? -1 : Infinity
      })
      return undefined
    }

    /** Adds a ranked child and the text that follows it. */
    const append = (frame: RankFrame, rank: Rank): void => {
      if (typeof rank === "string") {
        frame.text += rank
      } else {
        frame.parts.push(frame.text, rank)
        frame.text = ""
      }
      frame.index += 1
      frame.text += frame.texts[frame.index]!
    }

    const first = enter(root as object)
    if (first !== undefined) return first
    for (;;) {
      const frame = frames[frames.length - 1]!
      if (frame.index < frame.children.length) {
        const rank = enter(frame.children[frame.index]!)
        if (rank !== undefined) append(frame, rank)
        continue
      }
      frames.pop()
      onPath.delete(frame.object)
      const rank = frame.parts.length === 0 && frame.text.length <= inlineLimit
        ? frame.text
        : node([...frame.parts, frame.text])
      if (frame.lowest > frames.length) known.set(frame.object, rank)
      const parent = frames[frames.length - 1]
      if (parent === undefined) return rank
      parent.lowest = Math.min(parent.lowest, frame.lowest)
      append(parent, rank)
    }
  }
}

/** A position in the text a rank spells. */
interface RankReader {
  readonly stack: Array<{ readonly parts: ReadonlyArray<Rank>; index: number }>
  text: string
  at: number
  done: boolean
}

const reading = (rank: Rank): RankReader => ({ stack: [{ parts: [rank], index: 0 }], text: "", at: 0, done: false })

/** Moves a reader that has used up its text to its next part, or marks it done. */
const advance = (reader: RankReader): Rank | undefined => {
  for (
    let frame = reader.stack[reader.stack.length - 1];
    frame !== undefined;
    frame = reader.stack[reader.stack.length - 1]
  ) {
    if (frame.index < frame.parts.length) return frame.parts[frame.index++]
    reader.stack.pop()
  }
  return undefined
}

const load = (reader: RankReader, part: Rank | undefined): void => {
  if (part === undefined) {
    reader.done = true
  } else if (typeof part === "string") {
    reader.text = part
    reader.at = 0
  } else {
    reader.stack.push({ parts: part.parts, index: 0 })
  }
}

/**
 * Compares the texts two ranks spell, in UTF-16 code units, without building
 * either text. Two readers that reach the same part at once step over it.
 */
const compareRank = (left: Rank, right: Rank): number => {
  if (typeof left === "string" && typeof right === "string") return compareText(left, right)
  const a = reading(left)
  const b = reading(right)
  for (;;) {
    const length = Math.min(a.text.length - a.at, b.text.length - b.at)
    for (let offset = 0; offset < length; offset++) {
      const unitA = a.text.charCodeAt(a.at + offset)
      const unitB = b.text.charCodeAt(b.at + offset)
      if (unitA !== unitB) return unitA < unitB ? -1 : 1
    }
    a.at += length
    b.at += length
    const endA = a.at === a.text.length
    const endB = b.at === b.text.length
    if (endA && endB) {
      const partA = advance(a)
      const partB = advance(b)
      if (partA === partB && partA !== undefined) continue
      load(a, partA)
      load(b, partB)
    } else if (endA) {
      load(a, advance(a))
    } else {
      load(b, advance(b))
    }
    if (a.done || b.done) return a.done ? b.done ? 0 : -1 : 1
  }
}

/** The rank of a map entry: its key's rank, U+0000, then its value's. */
const entryRank = (key: Rank, entry: Rank): Rank =>
  typeof key === "string" && typeof entry === "string"
    ? `${key}\u0000${entry}`
    : { id: -1, parts: [key, "\u0000", entry] }

/** Sorts values by rank, keeping the original order of equal ranks. */
const byRank = <A>(values: ReadonlyArray<A>, rankOf: (value: A) => Rank): Array<A> =>
  values
    .map((value) => ({ value, rank: rankOf(value) }))
    .sort((left, right) => compareRank(left.rank, right.rank))
    .map(({ value }) => value)

const keepIntegrity = (source: object, copy: object): void => {
  if (Object.isFrozen(source)) Object.freeze(copy)
  else if (Object.isSealed(source)) Object.seal(copy)
  else if (!Object.isExtensible(source)) Object.preventExtensions(copy)
}

type Unbox = (value: object) => unknown

/** Reads the value of a boxed primitive, so its copy can be boxed again. */
const unboxers: ReadonlyMap<NativeBrand | undefined, Unbox> = new Map<NativeBrand | undefined, Unbox>([
  ["Number", (value) => Number.prototype.valueOf.call(value)],
  ["String", (value) => String.prototype.valueOf.call(value)],
  ["Boolean", (value) => Boolean.prototype.valueOf.call(value)],
  ["BigInt", (value) => BigInt.prototype.valueOf.call(value)],
  ["Symbol", (value) => Symbol.prototype.valueOf.call(value)]
])

const shellOf = (value: object, brand: NativeBrand | undefined): object => {
  const prototype = Object.getPrototypeOf(value)
  const unbox = unboxers.get(brand)
  const shell: object = unbox !== undefined
    ? Object(unbox(value))
    : brand === "Set"
    ? new Set()
    : brand === "Map"
    ? new Map()
    : Array.isArray(value)
    ? []
    : Object.create(prototype)
  if (Object.getPrototypeOf(shell) !== prototype) Object.setPrototypeOf(shell, prototype)
  return shell
}

/** An object whose copy is being filled. */
interface CopyFrame {
  readonly source: object
  readonly brand: NativeBrand | undefined
  readonly shell: object
  /** A set's entries, or a map's keys and values in turn; empty otherwise. */
  readonly entries: ReadonlyArray<unknown>
  /** The copies of `entries` made so far. */
  readonly copied: Array<unknown>
  /** The own keys, read once the entries are in the shell. */
  keys: ReadonlyArray<string | symbol> | undefined
  /** How many keys are defined on the shell. */
  index: number
}

/** What a copy returns for an object whose copy has only started. */
const started = Symbol("started")

/**
 * Copies `value` with every `Set`'s entries and every `Map`'s entries in
 * sorted order, at every depth, so that equal collections encode to equal
 * bytes.
 *
 * - Entries are ordered by a stable text rank of their sorted value, compared
 *   in UTF-16 code units. A `Map` orders by key, then by value.
 * - Arrays keep their order, because array order is meaningful. Object keys
 *   are left alone, because `Canonical` already sorts them.
 * - It walks the value, not a Schema. Every own data property is visited,
 *   enumerable or not, and a copy keeps its prototype, property descriptors,
 *   and frozen, sealed or non-extensible state. State held in private class
 *   fields or internal slots is unreachable, so a class that keeps a
 *   collection there must encode it in a stable order itself.
 * - A boxed primitive that holds a collection keeps its primitive value.
 * - It copies only what reaches a collection. Everything else, including any
 *   object a collection holds that holds none itself, keeps its reference.
 *   Cycles and shared references survive the copy.
 * - Accessors are copied as accessors and never invoked. `Date`, `RegExp`,
 *   `URL`, buffers and typed arrays are leaves.
 * - It keeps its own stack, so nesting depth is bounded by memory and the
 *   order never depends on the runtime's call stack. An object on no cycle
 *   is ranked once however often it is shared.
 *
 * @example
 * ```ts
 * import { sortCollections } from "@smthrs/canonical"
 *
 * [...sortCollections(new Set(["b", "a"]))] // ["a", "b"]
 * ```
 *
 * @param value - Any value; it is never mutated.
 * @returns `value` itself when it reaches no collection, otherwise a sorted copy.
 * @throws {RangeError} Only one the engine raises while an object is inspected.
 *
 * @category transformations
 * @since 1.0.0
 */
export const sortCollections = <A>(value: A): A => {
  const dirty = dirtyObjects(value)
  if (dirty.size === 0) return value
  const copies = new Map<object, object>()
  const building = new Set<object>()
  const rank = ranker(building)
  const frames: Array<CopyFrame> = []

  /** The copy of `current`, or `started` after starting one. */
  const copy = (current: unknown): unknown => {
    if (!isObject(current) || !dirty.has(current)) return current
    const known = copies.get(current)
    if (known !== undefined) return known
    // A function is never dirty: the walk reads no members from one.
    const brand = brandOf(current)
    const shell = shellOf(current, brand)
    copies.set(current, shell)
    building.add(shell)
    const entries: Array<unknown> = []
    if (brand === "Set") setEntries(current, entries)
    else if (brand === "Map") mapEntries(current, entries)
    frames.push({ source: current, brand, shell, entries, copied: [], keys: undefined, index: 0 })
    return started
  }

  /** Puts the copied entries into the shell in rank order. */
  const fill = ({ brand, copied, shell }: CopyFrame): void => {
    if (brand === "Set") {
      for (const entry of byRank(copied, rank)) Reflect.apply(Set.prototype.add, shell, [entry])
    } else if (brand === "Map") {
      const pairs: Array<readonly [unknown, unknown]> = []
      for (let index = 0; index < copied.length; index += 2) pairs.push([copied[index], copied[index + 1]])
      for (const [key, entry] of byRank(pairs, ([key, entry]) => entryRank(rank(key), rank(entry)))) {
        Reflect.apply(Map.prototype.set, shell, [key, entry])
      }
    }
  }

  // The root reaches a collection, so its copy starts here.
  copy(value)
  for (let frame = frames[frames.length - 1]; frame !== undefined; frame = frames[frames.length - 1]) {
    if (frame.copied.length < frame.entries.length) {
      const copied = copy(frame.entries[frame.copied.length])
      if (copied !== started) frame.copied.push(copied)
      continue
    }
    if (frame.keys === undefined) {
      fill(frame)
      frame.keys = Reflect.ownKeys(frame.source)
    }
    const key = frame.keys[frame.index]
    if (key === undefined) {
      keepIntegrity(frame.source, frame.shell)
      building.delete(frame.shell)
      frames.pop()
      continue
    }
    const descriptor = Reflect.getOwnPropertyDescriptor(frame.source, key)!
    if ("value" in descriptor) {
      const copied = copy(descriptor.value)
      if (copied === started) continue
      descriptor.value = copied
    }
    Reflect.defineProperty(frame.shell, key, descriptor)
    frame.index += 1
  }
  return copies.get(value as object) as A
}
