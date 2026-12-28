// The static-site stacks share one patched Alchemy CLI and provider.
import { DurableObject, KV, providers, RateLimit, state, Worker } from "@alchemy.run/cloudflare"
export { Stack } from "alchemy"
export const Cloudflare = { DurableObject, KV, providers, RateLimit, state, Worker } as const
