import pinned from "./code-storage.json" with { type: "json" }

// Code Storage's own contract, pinned by `pin.mjs`, for the scripted service in `fixtures.ts` to answer by. Without it
// the stand-in only repeats what the client believes, and a client that misreads the docs still passes.

interface Shape {
  readonly $ref?: string
  readonly allOf?: ReadonlyArray<Shape>
  readonly type?: string
  readonly properties?: Readonly<Record<string, Shape>>
  readonly required?: ReadonlyArray<string>
  readonly items?: Shape
  readonly enum?: ReadonlyArray<unknown>
  readonly minimum?: number
  readonly maximum?: number
}
interface Operation {
  readonly scopes: ReadonlyArray<string>
  readonly query: Readonly<Record<string, Shape>>
  readonly body?: Shape
  readonly responses: Readonly<Record<string, Shape>>
}

const schemas: Readonly<Record<string, Shape>> = pinned.schemas
const paths = pinned.paths as Readonly<Record<string, Readonly<Record<string, Operation>>>>

/** The documented operation, by its path template such as `/api/repos/{repo_name}/files`. */
export const operation = (method: string, path: string): Operation => {
  const found = paths[path]?.[method.toLowerCase()]
  if (found === undefined) throw new Error(`Code Storage documents no ${method} ${path}`)
  return found
}

const resolve = (shape: Shape): Shape => {
  if (shape.$ref !== undefined) return resolve(schemas[shape.$ref.split("/").at(-1)!]!)
  if (shape.allOf === undefined) return shape
  const parts = shape.allOf.map(resolve)
  return {
    type: "object",
    properties: Object.assign({}, ...parts.map((part) => part.properties)),
    required: parts.flatMap((part) => part.required ?? [])
  }
}

const typeOf = (value: unknown) =>
  Array.isArray(value)
    ? "array"
    : value === null
    ? "null"
    : Number.isInteger(value)
    ? "integer"
    : typeof value

/** Every way `value` breaks `shape`: an undocumented or missing property, another type, or a value out of range. */
export const violations = (shape: Shape, value: unknown, at = "body"): ReadonlyArray<string> => {
  const { enum: allowed, items, maximum, minimum, properties, required = [], type } = resolve(shape)
  if (type !== undefined && typeOf(value) !== type) return [`${at} is ${typeOf(value)}, not ${type}`]
  if (allowed !== undefined && !allowed.includes(value)) return [`${at} is ${String(value)}`]
  if (typeof value === "number" && (value > (maximum ?? value) || value < (minimum ?? value))) {
    return [`${at} is ${value}`]
  }
  if (Array.isArray(value)) return value.flatMap((each, index) => violations(items ?? {}, each, `${at}[${index}]`))
  if (properties === undefined) return []
  const fields = Object.entries(value as object)
  return [
    ...required.filter((name) => !fields.some(([key]) => key === name)).map((name) => `${at}.${name} is missing`),
    ...fields.flatMap(([key, field]) =>
      properties[key] === undefined
        ? [`${at}.${key} is undocumented`]
        : violations(properties[key], field, `${at}.${key}`)
    )
  ]
}

/** Every way a request breaks its operation: its query, each value read as its documented type, and its JSON body. */
export const requestViolations = (documented: Operation, url: URL, body: unknown): ReadonlyArray<string> => [
  ...[...url.searchParams].flatMap(([name, text]) => {
    const shape = documented.query[name]
    if (shape === undefined) return [`?${name} is undocumented`]
    const value = shape.type === "string" ? text : /^(?:true|false|\d+)$/.test(text) ? JSON.parse(text) : text
    return violations(shape, value, `?${name}`)
  }),
  ...(body === undefined
    ? []
    : documented.body === undefined
    ? ["a body is undocumented"]
    : violations(documented.body, body))
]
