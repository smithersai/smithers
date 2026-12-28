import type { State } from "../src/durableState.ts";
import type { BugWorkerEnv } from "../src/env.ts";
import { createBugWorker, RateLimiter as DeployedRateLimiter } from "../src/worker.ts";

/**
 * The deployed Worker and Durable Object, with two test headers:
 * `x-test-clock-lag` sets the Worker's clock back by that many milliseconds, as
 * a report charged late carries it, and `x-test-keys` answers the storage keys
 * of the object it names.
 */
type ListedState = State & { storage: { list(): Promise<Map<string, unknown>> } };

export class RateLimiter extends DeployedRateLimiter {
  constructor(private readonly state: ListedState, env: BugWorkerEnv) {
    super(state, env);
  }

  override async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== "/keys") return super.fetch(request);
    return Response.json([...(await this.state.storage.list()).keys()]);
  }
}

export default {
  fetch(request: Request, env: BugWorkerEnv): Promise<Response> {
    const name = request.headers.get("x-test-keys");
    if (name) return env.RATE_LIMITS.getByName(name).fetch(new Request("https://rate-limiter/keys"));
    const lag = Number(request.headers.get("x-test-clock-lag") ?? "0");
    return createBugWorker({ now: () => Date.now() - lag }).fetch(request, env);
  },
};
