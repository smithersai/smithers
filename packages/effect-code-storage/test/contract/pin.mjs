// Pins the part of Code Storage's published contract this package uses, for `contract.ts` to hold the scripted service
// to. Run `node test/contract/pin.mjs` to read it again, then review the diff: a changed rule is a changed client.
import { readFile, writeFile } from "node:fs/promises"

const source = "https://code.storage/docs/openapi.json"
const routes = {
  "/api/repos": ["post"],
  "/api/repos/{repo_name}": ["delete"],
  "/api/repos/{repo_name}/branches": ["get"],
  "/api/repos/{repo_name}/branches/create": ["post"],
  "/api/repos/{repo_name}/commits": ["get"],
  "/api/repos/{repo_name}/file": ["get"],
  "/api/repos/{repo_name}/files": ["get"],
  "/api/repos/{repo_name}/tags": ["get"],
  "/api/repos/{repo_name}/upstream/pull": ["post"]
}

// A saved copy can be given instead, so the pin can be rebuilt offline.
const document = process.argv[2] === undefined
  ? await (await fetch(source)).json()
  : JSON.parse(await readFile(process.argv[2], "utf8"))
const schemas = {}
const keep = (value) => {
  if (Array.isArray(value)) return value.map(keep)
  if (value === null || typeof value !== "object") return value
  const name = value.$ref?.split("/").at(-1)
  if (name !== undefined && schemas[name] === undefined) {
    schemas[name] = {}
    schemas[name] = keep(document.components.schemas[name])
  }
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => key !== "examples" && key !== "example").map(([key, child]) => [key, keep(child)])
  )
}
const content = (body) => keep(body?.content?.["application/json"]?.schema)
const paths = Object.fromEntries(
  Object.entries(routes).map(([path, methods]) => [
    path,
    Object.fromEntries(methods.map((method) => {
      const operation = document.paths[path][method]
      return [method, {
        scopes: operation["x-permission-scopes"],
        query: Object.fromEntries(
          operation.parameters.filter((each) => each.in === "query").map((each) => [each.name, {
            ...each.schema,
            description: each.description
          }])
        ),
        body: content(operation.requestBody),
        responses: Object.fromEntries(
          Object.entries(operation.responses).filter(([status]) => status < "300").map(([status, response]) => [
            status,
            content(response) ?? {}
          ])
        )
      }]
    }))
  ])
)
const pinned = {
  source,
  read: new Date().toISOString().slice(0, 10),
  paths,
  schemas: Object.fromEntries(Object.entries(schemas).sort(([a], [b]) => a < b ? -1 : 1))
}
await writeFile(new URL("./code-storage.json", import.meta.url), `${JSON.stringify(pinned, null, 2)}\n`)
