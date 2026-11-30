import { fileURLToPath } from "node:url"
import { materialize } from "../../gui-assets/release.mjs"

/** The headless debugger fetches the separately released client only when the UI is enabled. */
export const ensure = (): Promise<string> => materialize("debugger", fileURLToPath(new URL("..", import.meta.url)))
