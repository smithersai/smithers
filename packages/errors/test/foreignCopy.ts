import { vi } from "vitest"

// Clearing the module registry makes the next import evaluate the source
// again, as a duplicated dependency or a second module format does. The class
// it returns is a different constructor from the one the tests import.
vi.resetModules()
const copy = await import("../src/SmithersError.vibe")

class ForeignIntegrationError extends copy.SmithersError {
  declare readonly _tag: "IntegrationError"

  constructor() {
    super("INTEGRATION_ERROR", "poll failed")
    this._tag = "IntegrationError"
  }
}

export const foreignBase: unknown = new copy.SmithersError("INTEGRATION_ERROR", "poll failed")
export const foreignSubclass: unknown = new ForeignIntegrationError()
/** A base instance as a log line or a response body carries it. */
export const decodedBase: unknown = JSON.parse(JSON.stringify(foreignBase))
