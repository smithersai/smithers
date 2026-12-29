/**
 * Collects the real provider tests without executing model calls.
 *
 * @since 0.1.0
 */
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { createVitest } from "vitest/node"
import { registerRootCleanup } from "../../../../../repo-targets/test-utils/vitest-root-temp.mjs"

// Vite may use slash-separated module ids even on a Windows host.
const portableId = (id: string) => id.replaceAll("\\", "/")
const implementations = new Set([
  fileURLToPath(new URL("../../../examples/12-agent-live-smoke.ts", import.meta.url)),
  fileURLToPath(new URL("../../../examples/13-agent-live-smoke-local.ts", import.meta.url)),
  fileURLToPath(new URL("../../../examples/14-agent-live-smoke-gemini.ts", import.meta.url))
].map(portableId))
const implementationImports: string[] = []

// Bypass the suite's credential masking to prove each test owns its gate.
const runner = await createVitest("test", { config: false, watch: false, maxWorkers: 1, reporters: [] }, {
  plugins: [{
    name: "assert-live-selection-imports",
    load(id) {
      if (implementations.has(portableId(id.split("?")[0]!))) {
        implementationImports.push(id)
        // Fail before transforming the native agent stack. Listing tests must
        // remain bounded even when a live test accidentally imports it eagerly.
        throw new Error(`Live test selection loaded an implementation: ${id}`)
      }
    }
  }]
})
const rootScratch: string = Reflect.get(runner, "_tmpDir")
try {
  registerRootCleanup(runner)
  // Static collection cannot evaluate environment-dependent skipIf conditions
  // or Effect test options. Import the declarations without running their bodies.
  const { testModules, unhandledErrors } = await runner.collect([
    "test/examples/12-agent-live-smoke.test.ts",
    "test/examples/13-agent-live-smoke-local.test.ts",
    "test/examples/14-agent-live-smoke-gemini.test.ts"
  ], { staticParse: false })
  assert.deepEqual(implementationImports, [], "collection must defer live implementations until test execution")
  if (unhandledErrors.length > 0) throw new AggregateError(unhandledErrors)
  const tests = testModules.flatMap((module) =>
    [...module.children.allTests()].map((test) => ({
      file: portableId(module.relativeModuleId),
      name: test.fullName,
      mode: test.options.mode,
      timeout: test.options.timeout
    }))
  )
  process.stdout.write(JSON.stringify(tests))
} finally {
  await runner.close()
  assert.equal(existsSync(rootScratch), false, "collection must reclaim root SSR scratch")
}
