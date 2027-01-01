/**
 * The typed cells a job's `strategy.matrix` expands to, as GitHub Actions
 * expands a literal matrix: the product of its axes, less every cell an
 * `exclude` entry matches, then each `include` entry merged into every cell
 * whose original axes it agrees with, or added as a cell of its own when it
 * agrees with none. A matrix whose values are not all literal, or that is
 * too wide, has no cells here, and its job is blocked.
 *
 * @since 1.0.0
 */

import { compareText } from "../chain/index.ts"
import { type Cell, isRecord, record } from "./WorkflowScope.ts"

/**
 * The most cells one job's matrix expands to before it is blocked.
 *
 * @category constants
 * @since 1.0.0
 */
export const MAX_MATRIX_CELLS = 64

/** The most cells the axes' product may reach before its `exclude` entries narrow it. */
const MAX_PRODUCT = MAX_MATRIX_CELLS * 64

type Literal = string | number | boolean

const isLiteral = (value: unknown): value is Literal =>
  typeof value === "number" || typeof value === "boolean" || (typeof value === "string" && !value.includes("${{"))

/** The entries of an `include` or `exclude` list, each a mapping of literal values, or `null` when one is not. */
const entriesOf = (value: unknown): ReadonlyArray<Cell> | null => {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const entries = value.filter(isRecord)
  return entries.length === value.length && entries.every((entry) => Object.values(entry).every(isLiteral))
    ? (entries as ReadonlyArray<Cell>)
    : null
}

const matches = (cell: Cell, entry: Cell, keys: ReadonlyArray<string>): boolean =>
  keys.every((key) => Object.hasOwn(cell, key) && cell[key] === entry[key])

/**
 * The typed cells of a job's `strategy`, in GitHub's order, or `null` when its matrix is not literal, names an
 * `exclude` key no axis has, expands to no cell, or to more than `MAX_MATRIX_CELLS`. No matrix is one empty cell.
 *
 * @category inventory
 * @since 1.0.0
 * @throws {never}
 */
export const cellsOf = (strategy: unknown): ReadonlyArray<Cell> | null => {
  const matrix = record(strategy)["matrix"]
  if (matrix === undefined) return [{}]
  if (!isRecord(matrix)) return null
  const include = entriesOf(matrix["include"])
  const exclude = entriesOf(matrix["exclude"])
  if (include === null || exclude === null) return null
  const axes = Object.entries(matrix)
    .filter(([axis]) => axis !== "include" && axis !== "exclude")
    .sort(([a], [b]) => compareText(a, b))
  let product: Array<Cell> = [{}]
  for (const [axis, values] of axes) {
    if (!Array.isArray(values) || values.length === 0 || !values.every(isLiteral)) return null
    product = product.flatMap((cell) => values.map((value) => ({ ...cell, [axis]: value })))
    if (product.length > MAX_PRODUCT) return null
  }
  const original = axes.map(([axis]) => axis)
  // GitHub refuses an `exclude` that names a key no axis declares.
  if (exclude.some((entry) => Object.keys(entry).some((key) => !original.includes(key)))) return null
  if (axes.length === 0 && include.length === 0) return [{}]
  // With no axes, every `include` entry is a cell of its own.
  const kept = axes.length === 0
    ? []
    : product.filter((cell) => !exclude.some((entry) => matches(cell, entry, Object.keys(entry))))
  // An `include` entry extends every kept cell whose original axes it agrees with; a value it adds may be
  // overwritten by a later entry, an original one never is. An entry that extends no cell is a cell of its own.
  const cells: Array<Cell> = kept.map((cell) => ({ ...cell }))
  const added: Array<Cell> = []
  for (const entry of include) {
    const shared = Object.keys(entry).filter((key) => original.includes(key))
    let extended = false
    kept.forEach((cell, index) => {
      if (!matches(cell, entry, shared)) return
      cells[index] = { ...cells[index], ...entry }
      extended = true
    })
    if (!extended) added.push({ ...entry })
  }
  const all = [...cells, ...added]
  return all.length === 0 || all.length > MAX_MATRIX_CELLS ? null : all
}
