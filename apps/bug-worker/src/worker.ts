import type { BugWorkerDeps } from "./deps.ts";
import type { BugWorkerEnv } from "./env.ts";
import { bugReportSchema } from "./bugReportSchema.ts";
import type { z } from "zod";
import { type Admission, admit, clientAddress, RATE_LIMIT_PER_HOUR, RateLimiterUnavailable } from "./checkRateLimit.ts";
import { demoSubmissionSchema } from "./demoRequestSchema.ts";
import type { DemoResult } from "./demoReceipt.ts";
import { isOperator } from "./isOperator.ts";
import { type FailureCode, logAccepted, logFailure } from "./logFailure.ts";
import { newBugId } from "./newBugId.ts";
import { publicBaseUrl } from "./publicBaseUrl.ts";
import { readBodyBounded } from "./readBodyBounded.ts";

export type { BugWorkerDeps } from "./deps.ts";
export type { BugWorkerEnv, BugKv } from "./env.ts";
export { RateLimiter } from "./RateLimiter.ts";

const MAX_PAYLOAD_BYTES = 256 * 1024;
/**
 * Holds the longest valid demo request as compact JSON: 5,848 characters across
 * five fields, even when a client sends each as a six-byte unicode escape.
 */
const MAX_DEMO_REQUEST_BYTES = 36 * 1024;

/** The most IDs one operator list answers; KV allows up to 1000. */
const LIST_LIMIT = 100;

/**
 * Permissive on purpose for anonymous intake: the CLI is the main client, but
 * anyone may POST. Operator reads carry none of these: they are not meant for
 * a browser on another origin.
 */
const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
} as const;

/** Operator answers hold private submissions: never cached, never sniffed. */
const OPERATOR_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
} as const;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", ...CORS_HEADERS },
  });
}

function operatorJson(status: number, body: string): Response {
  return new Response(body, { status, headers: OPERATOR_HEADERS });
}

/** The stable failure code for an exception thrown during intake or a read. */
function failureCode(error: unknown): FailureCode {
  return error instanceof RateLimiterUnavailable ? "rate_limiter_unavailable" : "storage_unavailable";
}

/**
 * Read a JSON body of at most `maxBytes` and validate it against `schema`.
 * Answers the 413 or 400 refusal instead when the body is too large, breaks
 * off, is not JSON, or fails the schema.
 */
async function readIntake<T>(request: Request, maxBytes: number, schema: z.ZodType<T>, invalid: string): Promise<{ data: T } | Response> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > maxBytes) {
    return json(413, { error: "payload too large", maxBytes });
  }

  let raw: string | null;
  try {
    raw = await readBodyBounded(request, maxBytes);
  } catch {
    return json(400, { error: "body could not be read" });
  }
  if (raw === null) {
    return json(413, { error: "payload too large", maxBytes });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return json(400, { error: "body must be JSON" });
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    // Field paths only: a schema library's own messages are jargon, never a reply.
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.map(String).join(".") || "(body)"))];
    return json(400, { error: invalid, fields });
  }
  return { data: result.data };
}

async function handlePostBug(request: Request, env: BugWorkerEnv, clock: () => number): Promise<Response> {
  const route = "POST /api/bugs";
  const result = await readIntake(request, MAX_PAYLOAD_BYTES, bugReportSchema, "invalid bug report");
  if (result instanceof Response) return result;

  // Read the clock after the body: a client chooses how long its body takes,
  // and must not choose the hour its report is charged to.
  const now = clock();
  const id = newBugId(now);
  let record: string;
  try {
    record = JSON.stringify({ id, receivedAt: new Date(now).toISOString(), report: result.data });
  } catch {
    // JSON.parse accepts deeper nesting than JSON.stringify can write back.
    return json(400, { error: "report is nested too deeply" });
  }

  // The budgets count valid reports only, so rejected requests never spend a
  // reporter's hourly quota, and `admit` refunds a report the all-clients cap
  // refuses, so a flood's refusals never spend it either. A storage exception
  // escaping the fetch handler becomes workerd's 1101 HTML page; answer a clean
  // JSON error instead. An operator skips both budgets, so triage can still
  // file during a flood that has spent the all-clients cap.
  let admission: Admission;
  try {
    admission = await isOperator(request, env) ? { admitted: "yes", refund: async () => {} } : await admit(env, request, now);
  } catch (error) {
    logFailure("bug_report.failed", route, failureCode(error));
    return json(503, { error: "storage unavailable" });
  }
  if (admission.admitted === "client") {
    return json(429, { error: `rate limit exceeded (${RATE_LIMIT_PER_HOUR} reports per hour per IP)` });
  }
  if (admission.admitted === "all") {
    logFailure("bug_report.global_limit", route, "global_limit");
    return json(429, { error: "rate limit exceeded (too many reports this hour; try again later)" });
  }

  try {
    await env.BUGS.put(`bug:${id}`, record);
  } catch {
    logFailure("bug_report.failed", route, "storage_unavailable");
    // The report was not accepted, so it spends neither budget.
    await admission.refund();
    return json(503, { error: "storage unavailable" });
  }

  logAccepted("bug_report.accepted", route, id);
  return json(201, { id, url: `${publicBaseUrl(env, request)}/api/bugs/${id}` });
}

/** Validate before opening the submission's receipt object or spending its admission. */
async function handlePostDemoRequest(request: Request, env: BugWorkerEnv, now: () => number): Promise<Response> {
  const route = "POST /api/demo-requests";
  const result = await readIntake(request, MAX_DEMO_REQUEST_BYTES, demoSubmissionSchema, "invalid demo request");
  if (result instanceof Response) return result;
  const { submissionId, ...form } = result.data;
  let outcome: DemoResult;
  try {
    const stub = env.RATE_LIMITS.getByName("demo-receipt:" + submissionId);
    const response = await stub.fetch(new Request("https://rate-limiter/demo-receipt", {
      method: "POST", body: JSON.stringify({ submissionId, form, now: now(), client: clientAddress(request) }),
    }));
    if (!response.ok) throw new RateLimiterUnavailable();
    outcome = await response.json() as DemoResult;
  } catch {
    outcome = { status: "rate_limiter_unavailable" };
  }
  switch (outcome.status) {
    case "accepted":
    case "replayed":
      logAccepted(outcome.status === "accepted" ? "demo_request.accepted" : "demo_request.replayed", route, outcome.id);
      return json(201, { id: outcome.id });
    case "conflict":
      return json(409, { error: "submissionId already used for a different form" });
    case "client":
      return json(429, { error: `rate limit exceeded (${RATE_LIMIT_PER_HOUR} demo requests per hour per IP)` });
    case "all":
      logFailure("demo_request.global_limit", route, "global_limit");
      return json(429, { error: "rate limit exceeded (too many demo requests this hour; try again later)" });
    default:
      logFailure("demo_request.failed", route, outcome.status);
      return json(503, { error: "storage unavailable" });
  }
}

/** Operator read of one stored record: `bug:<id>` or `demo:<id>`. */
async function handleGetRecord(request: Request, env: BugWorkerEnv, kind: "bug" | "demo", id: string): Promise<Response> {
  const route = kind === "bug" ? "GET /api/bugs/:id" : "GET /api/demo-requests/:id";
  if (!(await isOperator(request, env))) {
    return operatorJson(401, JSON.stringify({ error: "x-bug-admin header required" }));
  }
  let stored: string | null;
  try {
    stored = await env.BUGS.get(`${kind}:${id}`);
  } catch {
    logFailure(kind === "bug" ? "bug_report.failed" : "demo_request.failed", route, "storage_unavailable");
    return operatorJson(503, JSON.stringify({ error: "storage unavailable" }));
  }
  if (stored === null) return operatorJson(404, JSON.stringify({ error: "not found" }));
  return operatorJson(200, stored);
}

/**
 * Operator list of stored IDs, oldest first (IDs sort by time). Answers
 * `{ids, cursor?}`; pass `?cursor=` to read the next page.
 */
async function handleList(request: Request, env: BugWorkerEnv, kind: "bug" | "demo"): Promise<Response> {
  const route = kind === "bug" ? "GET /api/bugs" : "GET /api/demo-requests";
  if (!(await isOperator(request, env))) {
    return operatorJson(401, JSON.stringify({ error: "x-bug-admin header required" }));
  }
  const cursor = new URL(request.url).searchParams.get("cursor") ?? undefined;
  try {
    const page = await env.BUGS.list({ prefix: `${kind}:`, limit: LIST_LIMIT, ...(cursor ? { cursor } : {}) });
    const ids = page.keys.map((key) => key.name.slice(kind.length + 1));
    return operatorJson(200, JSON.stringify(page.list_complete ? { ids } : { ids, cursor: page.cursor }));
  } catch {
    logFailure(kind === "bug" ? "bug_report.failed" : "demo_request.failed", route, "storage_unavailable");
    return operatorJson(503, JSON.stringify({ error: "storage unavailable" }));
  }
}

/**
 * Build the worker module with explicit deps; tests inject a controllable
 * clock. The default export uses the real clock.
 */
export function defaultBugWorkerDeps(): BugWorkerDeps {
  return {
    now: () => Date.now(),
  };
}

export function createBugWorker(overrides?: Partial<BugWorkerDeps>) {
  const deps: BugWorkerDeps = { ...defaultBugWorkerDeps(), ...overrides };
  return {
    async fetch(request: Request, env: BugWorkerEnv): Promise<Response> {
      const url = new URL(request.url);

      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      if ((request.method === "GET" || request.method === "HEAD") && url.pathname === "/healthz") {
        const healthy = json(200, { ok: true });
        return request.method === "HEAD" ? new Response(null, healthy) : healthy;
      }
      if (request.method === "POST" && url.pathname === "/api/bugs") {
        return handlePostBug(request, env, deps.now);
      }
      if (request.method === "POST" && url.pathname === "/api/demo-requests") {
        return handlePostDemoRequest(request, env, deps.now);
      }
      if (request.method === "GET" && url.pathname === "/api/bugs") {
        return handleList(request, env, "bug");
      }
      if (request.method === "GET" && url.pathname === "/api/demo-requests") {
        return handleList(request, env, "demo");
      }
      // An ID is 26 characters; 64 keeps every key under KV's 512-byte limit.
      const match = url.pathname.match(/^\/api\/(bugs|demo-requests)\/([A-Za-z0-9_-]{1,64})$/);
      if (request.method === "GET" && match) {
        return handleGetRecord(request, env, match[1] === "bugs" ? "bug" : "demo", match[2]!);
      }
      return json(404, { error: "not found" });
    },
  };
}

export default createBugWorker();
