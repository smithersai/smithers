// docs/observability.md is the telemetry contract: a metric nobody can look up is one nobody can alert on.
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, test } from "vitest"

const read = (directory: URL, include: (path: string) => boolean) =>
  readdirSync(directory, { recursive: true, encoding: "utf8" })
    .map((path) => path.replaceAll("\\", "/"))
    .filter(include)
    .map((path) => ({ path, text: readFileSync(fileURLToPath(new URL(path, directory)), "utf8") }))

test("every metric a Worker declares is named in the docs", () => {
  const docs = read(new URL("../docs/", import.meta.url), (path) => path.endsWith(".md")).map(({ text }) => text).join()
  const sources = read(
    new URL("./", import.meta.url),
    (path) => /\.(ts|vibe)$/.test(path) && !/\.test\.|(^|\/)(test|node_modules)\//.test(path),
  )
  const declared = sources.flatMap(({ path, text }) =>
    [...text.matchAll(/\bMetric\.(?:counter|gauge|histogram|summary|frequency)\(\s*"([^"]+)"/g)]
      .map(([, name]) => ({ path, name: name! }))
  )
  expect(declared.length).toBeGreaterThan(150)
  // Whole names: `smithers_x` is not documented by a row for `smithers_x_ms`.
  const documented = new Set(docs.match(/[a-z][a-z0-9_]*/g))
  expect(declared.filter(({ name }) => !documented.has(name))).toEqual([])
})
