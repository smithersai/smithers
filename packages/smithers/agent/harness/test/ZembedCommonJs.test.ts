import { build } from "esbuild"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { compileFunction } from "node:vm"
import { expect, it } from "vitest"

// A CommonJS bundle has no import.meta.url. The default constructor must take the
// Node image there, before it resolves the asset URL that only a browser needs.
it("runs a cell from a CommonJS bundle in Node", async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import { Effect } from "effect"
        import * as Cell from "../src/Cell.ts"
        import { make } from "../src/ZembedSandbox.ts"
        export const frame = () => Effect.gen(function*() {
          const realm = yield* (yield* make).openRealm({ flows: {} })
          return yield* realm.evaluate({ frame: 0, cell: Cell.source("ctx.done(42)"), call: () => Effect.never })
        }).pipe(Effect.scoped, Effect.runPromise)
      `,
      loader: "ts",
      resolveDir: fileURLToPath(new URL(".", import.meta.url))
    },
    bundle: true,
    format: "cjs",
    logLevel: "silent",
    packages: "external",
    platform: "node",
    write: false
  })
  const module: { exports: { frame?: () => Promise<{ outcome?: unknown }> } } = { exports: {} }
  compileFunction(bundle.outputFiles[0]!.text, ["require", "module", "exports"])(
    createRequire(import.meta.url),
    module,
    module.exports
  )
  const frame = await module.exports.frame!()
  expect(frame.outcome).toMatchObject({ transition: { value: 42 } })
})
