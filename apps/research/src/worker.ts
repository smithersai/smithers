import { Redacted } from "effect"
import { live } from "./agents.ts"
import { researchObject, worker } from "./host.ts"

export const ResearchTree = researchObject((env) => live(Redacted.make(env.OPENAI_API_KEY)))
export default worker
