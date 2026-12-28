import type { BugWorkerEnv } from "./env.ts";
import { logFailure } from "./logFailure.ts";

/**
 * The worker's request. A charge (the default) admits and counts one request
 * against `limit` for `hour`; a refund returns one admission charged to `hour`.
 */
export type RateLimitRequest =
  | { op?: "charge"; hour: number; limit: number }
  | { op: "refund"; hour: number };
/** The answer to a charge: whether it was admitted, and the hour it was charged to. */
export type RateLimitAnswer = { allowed: boolean; hour: number };

/**
 * Accepted bug reports per hour across all clients. Rotating addresses defeats
 * any per-client budget, so this bounds the KV bytes anonymous intake can add:
 * at most this many 256 KB reports (500 MB) an hour. It sits far above organic
 * volume so a flood needs 100 clients to spend it; operators bypass it, and a
 * refusal logs `bug_report.global_limit` so the flood is visible.
 */
export const BUG_REPORTS_PER_HOUR = 2000;
/**
 * Accepted demo requests per hour across all clients: at most 200 36 KB
 * requests (7.2 MB) an hour, far above what a sales inbox receives.
 */
export const DEMO_REQUESTS_PER_HOUR = 200;
/** Default budget: accepted writes per client per hour, per route bucket. */
export const RATE_LIMIT_PER_HOUR = 20;
/**
 * The client a request is charged to. Only Cloudflare's `cf-connecting-ip` is
 * trusted: `x-forwarded-for` is caller-written. An IPv6 client is charged per
 * /64, the smallest prefix one subscriber is routinely assigned, so rotating
 * addresses inside it shares one budget.
 */
export function clientAddress(request: Request): string {
  const ip = request.headers.get("cf-connecting-ip")?.trim().toLowerCase();
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  // An IPv4-mapped address (::ffff:192.0.2.1) is charged to its IPv4 address.
  if (ip.includes(".")) return ip.slice(ip.lastIndexOf(":") + 1);
  const [head = "", tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** The rate limiter could not answer: its Durable Object threw or answered a non-2xx status. */
export class RateLimiterUnavailable extends Error {
  constructor() {
    super("rate limiter unavailable");
  }
}

async function call(env: BugWorkerEnv, bucket: string, body: RateLimitRequest): Promise<unknown> {
  let answer: Response;
  try {
    answer = await env.RATE_LIMITS.getByName(bucket).fetch(new Request("https://rate-limiter/", { method: "POST", body: JSON.stringify(body) }));
  } catch {
    throw new RateLimiterUnavailable();
  }
  if (!answer.ok) throw new RateLimiterUnavailable();
  return answer.json();
}

/**
 * Admit one request against `bucket`'s hourly budget. The count lives in the
 * `RateLimiter` Durable Object named by the bucket, which increments it
 * atomically, so a concurrent burst gets exactly `limit` admissions. Answers
 * the hour the admission was charged to, which a refund names.
 */
export async function checkRateLimit(env: BugWorkerEnv, bucket: string, now: number, limit = RATE_LIMIT_PER_HOUR): Promise<RateLimitAnswer> {
  return await call(env, bucket, { hour: Math.floor(now / 3_600_000), limit }) as RateLimitAnswer;
}

/**
 * Return one report's admission charged to `hour` after the all-clients cap
 * refused it or its write failed. It never rejects: a limiter outage leaves the
 * admission spent until the hour ends, and is logged.
 */
async function refundReport(env: BugWorkerEnv, bucket: string, hour: number): Promise<void> {
  try {
    await call(env, bucket, { op: "refund", hour });
  } catch {
    logFailure("bug_report.refund_failed", "POST /api/bugs", "rate_limiter_unavailable");
  }
}

/** `admit`'s answer. `refund` returns both charges when the admitted report was not stored; it never rejects. */
export type Admission =
  | { admitted: "client" }
  | { admitted: "all" }
  | { admitted: "yes"; refund: () => Promise<void> };

/**
 * Charge a bug report to its client's budget, then to the all-clients cap. A
 * client over its budget is refused by its own object, so one client's flood
 * never holds a cap admission or reaches the object every reporter shares. A
 * report the cap refuses has its client charge refunded, so a flood cannot use
 * up a legitimate reporter's hour. Throws `RateLimiterUnavailable`.
 */
export async function admit(env: BugWorkerEnv, request: Request, now: number): Promise<Admission> {
  const bucket = `bugs:${clientAddress(request)}`;
  const client = await checkRateLimit(env, bucket, now);
  if (!client.allowed) return { admitted: "client" };
  const refundClient = () => refundReport(env, bucket, client.hour);
  let all: RateLimitAnswer;
  try {
    all = await checkRateLimit(env, "bugs:all", now, BUG_REPORTS_PER_HOUR);
  } catch (error) {
    await refundClient();
    throw error;
  }
  if (!all.allowed) {
    await refundClient();
    return { admitted: "all" };
  }
  return {
    admitted: "yes",
    refund: async () => {
      await Promise.all([refundClient(), refundReport(env, "bugs:all", all.hour)]);
    },
  };
}
