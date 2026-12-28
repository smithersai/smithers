import { WAITLIST_JOIN_ROUTE } from "../../mvp/src/features/waitlist/contract.ts"
import { chatApiProxy } from "./ChatApiProxy.ts"

export const isWaitlistJoin = (request: Request): boolean =>
  new URL(request.url).pathname === WAITLIST_JOIN_ROUTE

/** Admission, authentication, persistence and deduplication belong to the hosted waitlist. */
export const forwardWaitlistJoin = chatApiProxy("waitlist", "Repository waitlist is unavailable.")
