import { readFileSync, readdirSync } from "node:fs"
import { build } from "esbuild"
import vibelang from "vibelang-unplugin/esbuild"
import { resolve } from "node:path"
import { generate } from "./workshop-source.mjs"

// Compile the pinned clients into the app at release time. Never load JS
// from a saved proposal, a URL, a model or an imported receipt.
function harness(id, variant, original) {
  const steps = original ? variant.steps : generate(id, variant, {})
  const src = (step) =>
    steps
      .find((s) => s.id === step)
      .text.replace(/^import .+$/gm, "")
      .replace(/^export /gm, "")
  const prelude =
    id === "smithers"
      ? `
    const journals=new Map()
    const digest=JSON.stringify
    function open(path) {
      if (!journals.has(path)) journals.set(path,new Map())
      const store=journals.get(path)
      return {read:k=>store.get(k),write:(k,v)=>store.set(k,v)}
    }
    ${src("graph")}`
      : src("contracts") + src("state") + src("rpc")
  return `(settings)=>{ ${prelude}
    ${src("integration")}
    return {${id === "smithers" ? "execute" : "createMemoryClient"}} }`
}

const root = resolve(import.meta.dirname, "../../packages/smithers/flows")
let pending
export function bundle(recordings) {
  return (pending ??= compile(recordings))
}

async function compile(recordings) {
  const lab = resolve(import.meta.dirname, "lab")
  const guides = Object.fromEntries(
    readdirSync(lab)
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((name) => [name.slice(0, -3), readFileSync(resolve(lab, name), "utf8")])
  )
  const clients = Object.entries(recordings).flatMap(([id, recording]) =>
    recording.variants.map(
      (v) => JSON.stringify(id + "/" + v.profile) + ": [" + harness(id, v, true) + "," + harness(id, v, false) + "]"
    )
  )
  const result = await build({
    stdin: {
      contents: `
      import {Context,Effect,Layer} from "effect"
      import {createWorkshop} from "./workshop-core.mjs"
      export {Effect,Context,Layer}
      export const workshop=createWorkshop(${JSON.stringify(recordings)}, {${clients.join(",")}}, ${JSON.stringify(guides)})
    `,
      resolveDir: import.meta.dirname,
      loader: "ts"
    },
    alias: Object.fromEntries(
      ["flow", "engine", "canonical", "keys", "capability", "crypto", "journal", "database", "plan"].map((name) => [
        "@smthrs/" + name,
        resolve(root, name, "src")
      ])
    ),
    plugins: [vibelang({ root: resolve(root, "engine") })],
    bundle: true,
    write: false,
    platform: "browser",
    format: "esm",
    minify: true,
    target: "es2023",
    legalComments: "inline"
  })
  return result.outputFiles[0].text
}
