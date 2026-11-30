import { ConfigProvider, Effect } from "effect"
import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { materialize } from "../../gui-assets/release.mjs"
import { commandMaxSeconds } from "../src/features/sandbox/config.ts"

const app = fileURLToPath(new URL("..", import.meta.url))

/** Validate the configuration the GUI compiled in against the API it will call. */
export const installWorkbench = async (): Promise<string> => {
  const dir = await materialize("workbench", app)
  const expected = Effect.runSync(commandMaxSeconds.parse(ConfigProvider.fromEnv()))
  const contract = JSON.parse(await readFile(join(dir, "smithers-host-contract.json"), "utf8"))
  if (contract.schemaVersion !== 1 || !/^[0-9a-f]{40}$/.test(contract.sdkRevision) ||
      contract.sandboxCommandMaxSeconds !== expected) {
    throw new Error(`GUI release contract is incompatible with this host (expected schema 1 and sandbox command limit ${expected})`)
  }
  return dir
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await installWorkbench())
}
