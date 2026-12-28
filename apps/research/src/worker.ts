import { Redacted } from "effect"
import { live } from "./agents.ts"
import { researchObject, worker } from "./host.ts"

export const ResearchTree = researchObject((env) =>
  live(Redacted.make(env.OPENAI_API_KEY), env.CALL_TIMEOUT_MS ? Number(env.CALL_TIMEOUT_MS) : undefined)
)
export default worker
