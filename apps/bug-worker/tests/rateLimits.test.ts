import { describe, expect, test } from "bun:test";
import { BUG_REPORTS_PER_HOUR, checkRateLimit, clientAddress, RATE_LIMIT_PER_HOUR } from "../src/checkRateLimit.ts";
import type { BugWorkerEnv } from "../src/env.ts";
import { createBugWorker } from "../src/worker.ts";
import { memoryKv } from "./helpers/memoryKv.ts";
import { memoryRateLimits } from "./helpers/memoryDurableObjects.ts";

const worker = createBugWorker({ now: () => 1788500000000 });
const env = (now = () => 1788500000000): BugWorkerEnv & { BUGS: ReturnType<typeof memoryKv>; RATE_LIMITS: ReturnType<typeof memoryRateLimits> } => ({
  BUGS: memoryKv(), RATE_LIMITS: memoryRateLimits(memoryKv(), undefined, now), BUG_ADMIN_TOKEN: "admin",
});
const report = (headers: Record<string, string>) => new Request("https://bug.smithers.sh/api/bugs", {
  method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ summary: "flood" }),
});
const statuses = async (responses: Promise<Response>[]) => (await Promise.all(responses)).map((response) => response.status);
/** A report whose headers have arrived and whose body arrives on `send`. */
const held = (target: ReturnType<typeof createBugWorker>, e: BugWorkerEnv, ip: string) => {
  let send!: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      send = () => {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ summary: "late" })));
        controller.close();
      };
    },
  });
  const response = target.fetch(new Request("https://bug.smithers.sh/api/bugs", {
    method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body,
  }), e);
  return { send, response };
};
/** Run `body` with the Worker's failure log captured, and answer its lines. */
const failures = async (body: () => Promise<void>): Promise<Record<string, unknown>[]> => {
  const lines: Record<string, unknown>[] = [];
  const original = console.error;
  console.error = (line: string) => void lines.push(JSON.parse(line));
  try {
    await body();
  } finally {
    console.error = original;
  }
  return lines;
};
const stored = (e: ReturnType<typeof env>) => [...e.BUGS.dump().keys()].filter((key) => key.startsWith("bug:")).length;

describe("rate limits", () => {
  test("a concurrent burst from one client stores exactly the hourly budget", async () => {
    const e = env();
    const codes = await statuses(Array.from({ length: 3 * RATE_LIMIT_PER_HOUR }, () => worker.fetch(report({ "cf-connecting-ip": "203.0.113.5" }), e)));
    expect(codes.filter((code) => code === 201)).toHaveLength(RATE_LIMIT_PER_HOUR);
    expect(codes.filter((code) => code === 429)).toHaveLength(2 * RATE_LIMIT_PER_HOUR);
    expect(stored(e)).toBe(RATE_LIMIT_PER_HOUR);
  });

  test("rotating IPv6 addresses inside one /64 shares one budget", async () => {
    const e = env();
    const codes = await statuses(Array.from({ length: 2 * RATE_LIMIT_PER_HOUR }, (_, i) =>
      worker.fetch(report({ "cf-connecting-ip": `2001:db8:1:2:${i.toString(16)}::1` }), e)));
    expect(codes.filter((code) => code === 201)).toHaveLength(RATE_LIMIT_PER_HOUR);
  });

  test("x-forwarded-for never chooses the bucket", async () => {
    const e = env();
    const codes = await statuses(Array.from({ length: 2 * RATE_LIMIT_PER_HOUR }, (_, i) =>
      worker.fetch(report({ "x-forwarded-for": `198.51.100.${i}` }), e)));
    expect(codes.filter((code) => code === 201)).toHaveLength(RATE_LIMIT_PER_HOUR);
  });

  test("distinct clients together store at most the all-clients hourly cap", async () => {
    const e = env();
    const codes = await statuses(Array.from({ length: BUG_REPORTS_PER_HOUR + 50 }, (_, i) =>
      worker.fetch(report({ "cf-connecting-ip": `10.${i >> 8}.${i & 255}.1` }), e)));
    expect(codes.filter((code) => code === 201)).toHaveLength(BUG_REPORTS_PER_HOUR);
    expect(stored(e)).toBe(BUG_REPORTS_PER_HOUR);
  });

  test("an operator files while a flood holds the all-clients cap, and the refusal is logged", async () => {
    const e = env();
    const flood = await statuses(Array.from({ length: BUG_REPORTS_PER_HOUR }, (_, i) =>
      worker.fetch(report({ "cf-connecting-ip": `10.${i >> 8}.${i & 255}.1` }), e)));
    expect(flood.every((code) => code === 201)).toBe(true);
    const logged: string[] = [];
    const original = console.error;
    console.error = (line: string) => void logged.push(line);
    try {
      expect((await worker.fetch(report({ "cf-connecting-ip": "198.51.100.9" }), e)).status).toBe(429);
      expect((await worker.fetch(report({ "cf-connecting-ip": "198.51.100.9", "x-bug-admin": "admin" }), e)).status).toBe(201);
      expect((await worker.fetch(report({ "cf-connecting-ip": "198.51.100.9", "x-bug-admin": "wrong" }), e)).status).toBe(429);
    } finally {
      console.error = original;
    }
    expect(logged.map((line) => JSON.parse(line).event)).toEqual(["bug_report.global_limit", "bug_report.global_limit"]);
    expect(stored(e)).toBe(BUG_REPORTS_PER_HOUR + 1);
  });

  test("a counter charges an older hour to its stored window instead of rewinding it", async () => {
    const bucket = memoryRateLimits(memoryKv(), undefined, () => 0).getByName("bugs:all");
    const check = async (hour: number) => (await (await bucket.fetch(new Request("https://rate-limiter/", {
      method: "POST", body: JSON.stringify({ hour, limit: 2 }),
    }))).json() as { allowed: boolean }).allowed;
    expect([await check(11), await check(11), await check(11), await check(10), await check(11)])
      .toEqual([true, true, false, false, false]);
    expect([await check(12), await check(11), await check(12)]).toEqual([true, true, false]);
  });

  test("reports whose bodies arrive after the hour turns spend the new hour's budgets", async () => {
    let clock = Date.parse("2026-07-02T10:59:59.999Z");
    const late = createBugWorker({ now: () => clock });
    const e = env(() => clock);
    // Requests started before the boundary; their bodies arrive later.
    const client = Array.from({ length: 5 }, () => held(late, e, "203.0.113.5"));
    const global = Array.from({ length: 5 }, (_, i) => held(late, e, `198.51.100.${i}`));
    clock += 1;
    const fresh = await statuses(Array.from({ length: RATE_LIMIT_PER_HOUR }, () => late.fetch(report({ "cf-connecting-ip": "203.0.113.5" }), e)));
    expect(fresh.every((code) => code === 201)).toBe(true);
    for (const request of client) request.send();
    expect(await statuses(client.map((request) => request.response))).toEqual(client.map(() => 429));
    const flood = await statuses(Array.from({ length: BUG_REPORTS_PER_HOUR - RATE_LIMIT_PER_HOUR }, (_, i) =>
      late.fetch(report({ "cf-connecting-ip": `10.${i >> 8}.${i & 255}.1` }), e)));
    expect(flood.every((code) => code === 201)).toBe(true);
    const logged: string[] = [];
    const original = console.error;
    console.error = (line: string) => void logged.push(line);
    try {
      for (const request of global) request.send();
      expect(await statuses(global.map((request) => request.response))).toEqual(global.map(() => 429));
    } finally {
      console.error = original;
    }
    expect(logged.map((line) => JSON.parse(line).event)).toEqual(global.map(() => "bug_report.global_limit"));
    expect(stored(e)).toBe(BUG_REPORTS_PER_HOUR);
  });

  test("bodies released after the ended hour's alarm still share one budget", async () => {
    let clock = Date.parse("2026-07-02T10:59:59.000Z");
    const late = createBugWorker({ now: () => clock });
    const e = env(() => clock);
    const requests = Array.from({ length: 3 * RATE_LIMIT_PER_HOUR }, () => held(late, e, "203.0.113.5"));
    clock += 2000;
    await e.RATE_LIMITS.fireAlarms(clock);
    const codes: number[] = [];
    for (const request of requests) {
      request.send();
      codes.push((await request.response).status);
      await e.RATE_LIMITS.fireAlarms(clock);
    }
    expect(codes).toEqual(codes.map((_, i) => (i < RATE_LIMIT_PER_HOUR ? 201 : 429)));
    expect(stored(e)).toBe(RATE_LIMIT_PER_HOUR);
    // The report is stamped with the time it was received whole.
    expect([...e.BUGS.dump().values()].map((value) => JSON.parse(value).receivedAt))
      .toEqual(Array(RATE_LIMIT_PER_HOUR).fill("2026-07-02T11:00:01.000Z"));
  });

  test("a charge for an hour that ended on the counter's own clock spends its current hour", async () => {
    const now = Date.parse("2026-07-02T11:00:00.005Z");
    const e = env(() => now);
    // The Worker read its clock just before the boundary; the charge arrived after it.
    const charge = () => checkRateLimit(e, "bugs:203.0.113.5", now - 10, 2);
    const hour = Date.parse("2026-07-02T11:00:00.000Z") / 3_600_000;
    for (const allowed of [true, true, false]) {
      expect(await charge()).toEqual({ allowed, hour });
      await e.RATE_LIMITS.fireAlarms(now);
    }
    expect(e.RATE_LIMITS.alarmAt("bugs:203.0.113.5")).toBe((hour + 1) * 3_600_000);
  });

  test("a client over its budget is refused by its own counter, never the shared one", async () => {
    const e = env();
    const reached: string[] = [];
    const watched: BugWorkerEnv = { ...e, RATE_LIMITS: { getByName: (name) => { reached.push(name); return e.RATE_LIMITS.getByName(name); } } };
    const file = () => worker.fetch(report({ "cf-connecting-ip": "203.0.113.5" }), watched);
    for (let i = 0; i < RATE_LIMIT_PER_HOUR; i++) expect((await file()).status).toBe(201);
    reached.length = 0;
    expect(await statuses(Array.from({ length: 50 }, file))).toEqual(Array(50).fill(429));
    expect(reached).toEqual(Array(50).fill("bugs:203.0.113.5"));
  });

  test("a limiter outage after the client's charge gives that charge back", async () => {
    const e = env();
    const down: BugWorkerEnv = { ...e, RATE_LIMITS: { getByName: (name) =>
      name === "bugs:all" ? { fetch: async () => { throw new Error("object unavailable"); } } : e.RATE_LIMITS.getByName(name) } };
    const lines = await failures(async () => {
      expect((await worker.fetch(report({ "cf-connecting-ip": "203.0.113.5" }), down)).status).toBe(503);
    });
    expect(lines).toEqual([{ event: "bug_report.failed", route: "POST /api/bugs", code: "rate_limiter_unavailable" }]);
    expect(e.RATE_LIMITS.stored("bugs:203.0.113.5").get("window")).toMatchObject({ count: 0 });
  });

  test("a refund the limiter loses is logged and still answers the all-clients refusal", async () => {
    const lossy: BugWorkerEnv = { ...env(), RATE_LIMITS: { getByName: (name) => ({ fetch: async (request) => {
      const body = await request.json() as { op?: string; hour: number };
      if (body.op === "refund") throw new Error("object unavailable");
      return Response.json({ allowed: name !== "bugs:all", hour: body.hour });
    } }) } };
    const lines = await failures(async () => {
      const response = await worker.fetch(report({ "cf-connecting-ip": "203.0.113.5" }), lossy);
      expect(response.status).toBe(429);
      expect(await response.json()).toEqual({ error: "rate limit exceeded (too many reports this hour; try again later)" });
    });
    expect(lines).toEqual([
      { event: "bug_report.refund_failed", route: "POST /api/bugs", code: "rate_limiter_unavailable" },
      { event: "bug_report.global_limit", route: "POST /api/bugs", code: "global_limit" },
    ]);
  });

  test("refusals during a flood spend none of a reporter's budget", async () => {
    let clock = Date.parse("2026-07-02T10:00:00.000Z");
    const timed = createBugWorker({ now: () => clock });
    const e = env(() => clock);
    const flood = await statuses(Array.from({ length: BUG_REPORTS_PER_HOUR }, (_, i) =>
      timed.fetch(report({ "cf-connecting-ip": `10.${i >> 8}.${i & 255}.1` }), e)));
    expect(flood.every((code) => code === 201)).toBe(true);
    const original = console.error;
    console.error = () => {};
    try {
      for (let i = 0; i < RATE_LIMIT_PER_HOUR; i++) {
        expect((await timed.fetch(report({ "cf-connecting-ip": "198.51.100.9" }), e)).status).toBe(429);
      }
    } finally {
      console.error = original;
    }
    expect(e.RATE_LIMITS.stored("bugs:198.51.100.9").get("window")).toMatchObject({ count: 0 });
    clock += 3_600_000;
    const next = await statuses(Array.from({ length: RATE_LIMIT_PER_HOUR }, () =>
      timed.fetch(report({ "cf-connecting-ip": "198.51.100.9" }), e)));
    expect(next.every((code) => code === 201)).toBe(true);
  });

  test("one client's burst spends only its own budget of the all-clients cap", async () => {
    const e = env();
    const codes = await statuses(Array.from({ length: 3 * RATE_LIMIT_PER_HOUR }, () =>
      worker.fetch(report({ "cf-connecting-ip": "203.0.113.5" }), e)));
    expect(codes.filter((code) => code === 201)).toHaveLength(RATE_LIMIT_PER_HOUR);
    expect(e.RATE_LIMITS.stored("bugs:all").get("window")).toMatchObject({ count: RATE_LIMIT_PER_HOUR });
  });

  test("reports KV fails to store spend neither budget", async () => {
    const e = env();
    const put = e.BUGS.put;
    e.BUGS.put = async () => { throw new Error("KV namespace unavailable"); };
    const original = console.error;
    console.error = () => {};
    try {
      for (let i = 0; i < RATE_LIMIT_PER_HOUR; i++) {
        expect((await worker.fetch(report({ "cf-connecting-ip": "203.0.113.5" }), e)).status).toBe(503);
      }
    } finally {
      console.error = original;
    }
    e.BUGS.put = put;
    expect((await worker.fetch(report({ "cf-connecting-ip": "203.0.113.5" }), e)).status).toBe(201);
    for (const bucket of ["bugs:all", "bugs:203.0.113.5"]) {
      expect(e.RATE_LIMITS.stored(bucket).get("window")).toMatchObject({ count: 1 });
    }
  });

  test("a bucket's storage is deleted when its hour ends, and the next request counts one", async () => {
    let now = Date.parse("2026-07-02T10:15:00.000Z");
    const e = env(() => now);
    expect((await checkRateLimit(e, "bugs:203.0.113.5", now)).allowed).toBe(true);
    expect((await checkRateLimit(e, "bugs:203.0.113.5", now)).allowed).toBe(true);
    const end = Date.parse("2026-07-02T11:00:00.000Z");
    expect(e.RATE_LIMITS.alarmAt("bugs:203.0.113.5")).toBe(end);
    await e.RATE_LIMITS.fireAlarms(end - 1);
    expect(e.RATE_LIMITS.stored("bugs:203.0.113.5").size).toBe(1);
    now = end;
    await e.RATE_LIMITS.fireAlarms(end);
    expect(e.RATE_LIMITS.stored("bugs:203.0.113.5").size).toBe(0);
    expect(await checkRateLimit(e, "bugs:203.0.113.5", end)).toEqual({ allowed: true, hour: end / 3_600_000 });
    expect(e.RATE_LIMITS.stored("bugs:203.0.113.5").get("window")).toEqual({ hour: end / 3_600_000, count: 1 });
  });

  test("the all-clients cap takes at least 100 per-client budgets to spend", () => {
    expect(BUG_REPORTS_PER_HOUR / RATE_LIMIT_PER_HOUR).toBeGreaterThanOrEqual(100);
    expect(BUG_REPORTS_PER_HOUR * 256 * 1024).toBeLessThanOrEqual(512 * 1024 * 1024);
  });

  test("a client is its IPv4 address or its IPv6 /64", () => {
    const at = (ip?: string) => clientAddress(new Request("https://x/", { headers: ip ? { "cf-connecting-ip": ip } : {} }));
    expect(at("203.0.113.5")).toBe("203.0.113.5");
    expect(at("2001:DB8:0001:0002:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(at("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(at("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(at("::1")).toBe("0:0:0:0::/64");
    expect(at("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(at()).toBe("unknown");
  });
});
