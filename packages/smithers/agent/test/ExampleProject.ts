import { mkdirSync, symlinkSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * Run generated examples outside the checkout. A planner can be reading the
 * package tree while a test removes its scratch project. Preserve normal
 * package imports and the agent's self-reference without copying dependencies.
 */
export const exampleProject = (temporary: string): string => {
  const root = join(temporary, "project")
  const scope = join(root, "node_modules", "@smthrs")
  mkdirSync(scope, { recursive: true })
  // The workspace root can supply dependencies that aren't linked in the
  // package's own node_modules. Resolve from the example's authoring package
  // before creating junctions, so pnpm's relative links keep their meaning.
  const resolve = createRequire(import.meta.url).resolve
  const dependencies = [
    "@effect/platform-node",
    "@smthrs/engine",
    "@smthrs/flow",
    "@smthrs/model",
    "@smthrs/plan",
    "@smthrs/registry",
    "effect"
  ]
  for (const name of dependencies) {
    const link = join(root, "node_modules", name)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(dirname(resolve(name + "/package.json")), link, "junction")
  }
  symlinkSync(fileURLToPath(new URL("..", import.meta.url)), join(scope, "agent"), "junction")
  return root
}
