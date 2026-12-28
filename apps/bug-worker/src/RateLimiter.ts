import type { State } from "./durableState.ts";
import type { RateLimitAnswer, RateLimitRequest } from "./checkRateLimit.ts";
import type { BugWorkerEnv } from "./env.ts";
import { admitDemo, endDemoHour, receiveDemo, type DemoCharge, type DemoSubmission } from "./demoReceipt.ts";

export type { RateLimitAnswer, RateLimitRequest } from "./checkRateLimit.ts";

type Window = { hour: number; count: number };

const HOUR_MS = 3_600_000;

/**
 * One rate-limit bucket. A Durable Object runs one request at a time and the
 * count moves inside a storage transaction, so concurrent requests for the
 * same bucket cannot race past its budget the way a KV read-modify-write can.
 * Each window schedules an alarm at its end that deletes the object's
 * storage, so a bucket per client address leaves nothing stored once its hour
 * is over. Reachable only through the Worker's binding.
 *
 * workerd constructs the object with its state and bindings; tests also pass
 * the clock their Worker runs on.
 */
export class RateLimiter {
  constructor(
    private readonly ctx: State,
    private readonly env: BugWorkerEnv,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * POST a `RateLimitRequest`. A charge answers `RateLimitAnswer`; a refund
   * answers `{refunded}`. The window only moves forward: an hour older than
   * the stored one, or than this object's own clock, counts against the later.
   */
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/demo-receipt") {
      const submission = await request.json() as DemoSubmission;
      // Only this submission's object waits for its KV write. Different forms run independently.
      return this.ctx.blockConcurrencyWhile(() => receiveDemo(this.ctx.storage, this.env, submission));
    }
    if (path === "/demo-charge") {
      const charge = await request.json() as DemoCharge;
      return Response.json(await admitDemo(this.ctx.storage, charge));
    }
    const body = await request.json() as RateLimitRequest;
    if (body.op === "refund") {
      const refunded = await this.ctx.storage.transaction(async (txn) => {
        const window = await txn.get<Window>("window");
        // A window that has since rolled over has nothing to return.
        if (window === undefined || window.hour !== body.hour || window.count === 0) return false;
        await txn.put<Window>("window", { hour: window.hour, count: window.count - 1 });
        return true;
      });
      return Response.json({ refunded });
    }
    const { hour, limit } = body;
    const answer = await this.ctx.storage.transaction(async (txn) => {
      const window = await txn.get<Window>("window");
      // A late charge carries an older hour. The stored window keeps it from
      // rewinding the count. This object's clock keeps it from opening an hour
      // that has ended, whose cleanup alarm would fire at once and forget it.
      const current = Math.max(hour, window?.hour ?? 0, Math.floor(this.now() / HOUR_MS));
      const count = window?.hour === current ? window.count : 0;
      if (count >= limit) return { allowed: false, hour: current, opened: false };
      await txn.put<Window>("window", { hour: current, count: count + 1 });
      return { allowed: true, hour: current, opened: window?.hour !== current };
    });
    // A new window moves the cleanup alarm to its end. The alarm replaces the
    // previous one, so it never fires inside a live window.
    if (answer.opened) await this.ctx.storage.setAlarm((answer.hour + 1) * HOUR_MS);
    return Response.json({ allowed: answer.allowed, hour: answer.hour } satisfies RateLimitAnswer);
  }

  /**
   * The window has ended: drop the bucket, so the next request counts from one.
   * A demo hour drops its client counts first and its tickets with its receipts.
   */
  async alarm(): Promise<void> {
    if (await endDemoHour(this.ctx.storage)) return;
    await this.ctx.storage.deleteAll();
  }
}
