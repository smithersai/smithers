import { Effect, Layer, Option, Redacted } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import { SqlClient } from "effect/sql"
import { expect, test } from "vitest"
import * as Db from "../../db/TestDatabase.ts"
import { BillingProvider } from "./BillingProvider.ts"
import * as Store from "./BillingStore.vibe"
import * as Recovery from "./Recovery.vibe"
import { computeStripeHmacHex } from "./StripeCrypto.ts"
import * as Stripe from "./StripeProvider.vibe"

// Random orders, payments, refunds and disputes against a Stripe that loses responses, goes down, and delivers its
// events late, twice, out of order or never, while the worker dies between any two durable steps. Whatever happened,
// every order Stripe was paid for ends with exactly one top-up or a row in `compute_payment_review` that names it.

const SECRET = "local-signature-fixture"
const GITHUB_ID = 77221
const PACK = { id: "pack_10", cents: 1000, microUsd: 10_000_000 } as const
const TAX = 80
const LEASE_SECONDS = 900
const SALES = { enabled: true, buyers: String(GITHUB_ID) }

interface Session {
  readonly id: string
  readonly key: string | undefined
  readonly request: string
  readonly createdAt: number
  readonly order: string
  readonly person: string
  status: "open" | "complete" | "expired"
  paid: boolean
  failed: boolean
  refunded: number
  dispute: "none" | "under_review" | "won" | "lost"
}
interface Event {
  readonly id: string
  readonly type: string
  readonly object: () => Record<string, unknown>
}

const random = (seed: number) => {
  let state = seed
  const below = (n: number) => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % n
  }
  return { below, chance: (percent: number) => below(100) < percent, pick: <A>(items: ReadonlyArray<A>) => items[below(items.length)] }
}

/** Stripe as the worker sees it. `events` holds what it has not stopped delivering. */
class FakeStripe {
  readonly sessions: Session[] = []
  readonly events: Event[] = []
  down = false
  loseNextResponse = false
  /** Minutes since the run began. */
  now = 0
  private readonly prefix: string
  constructor(prefix: string) {
    this.prefix = prefix
  }

  /** Stripe sends IDs where the request does not ask for the objects. */
  view(session: Session, expand = ""): Record<string, unknown> {
    const charge = {
      id: `ch_${session.id}`, paid: true, amount: PACK.cents + TAX, amount_refunded: session.refunded,
      disputed: session.dispute !== "none", currency: "usd",
    }
    return {
      id: session.id, object: "checkout.session", status: session.status, mode: "payment", currency: "usd",
      payment_status: session.paid ? "paid" : "unpaid", client_reference_id: session.person,
      url: `https://checkout.stripe.com/${session.id}`,
      metadata: { person_id: session.person, order_id: session.order, pack_id: PACK.id },
      amount_subtotal: PACK.cents, amount_total: PACK.cents + TAX, total_details: { amount_tax: TAX, amount_discount: 0 },
      payment_intent: !session.paid ? null
        : expand === "payment_intent.latest_charge" ? { id: `pi_${session.id}`, status: "succeeded", latest_charge: charge }
        : `pi_${session.id}`,
    }
  }

  emit(type: string, session: Session): void {
    const id = `evt_${this.prefix}_${this.events.length}`
    // The body is the object when the event happened, not when it arrives.
    const at = type.startsWith("checkout.")
      ? this.view(session)
      : { id: type === "charge.refunded" ? `ch_${session.id}` : `re_${id}`, charge: `ch_${session.id}`, payment_intent: `pi_${session.id}` }
    this.events.push({ id, type, object: () => at })
  }

  /** The credit that what Stripe took and did not give back is worth. */
  owed(session: Session): number {
    if (!session.paid || session.dispute === "under_review" || session.dispute === "lost") return 0
    return { 0: 10_000_000, 540: 5_000_000, 1080: 0 }[session.refunded]!
  }

  respond(method: string, url: URL, key: string | undefined, body: URLSearchParams): Response {
    if (this.down) return new Response(null, { status: 503 })
    if (method === "POST") {
      // Stripe forgets a key after a day. A request without one always makes a session.
      const existing = this.sessions.find((item) => key !== undefined && item.key === key && this.now - item.createdAt < 24 * 60)
      if (existing && existing.request !== body.toString()) return new Response(null, { status: 400 })
      const session: Session = existing ?? {
        id: `cs_${this.prefix}_${this.sessions.length}`, key, request: body.toString(), createdAt: this.now,
        order: body.get("metadata[order_id]") ?? "", person: body.get("metadata[person_id]") ?? "",
        status: "open", paid: false, failed: false, refunded: 0, dispute: "none",
      }
      if (!existing) this.sessions.push(session)
      const lost = this.loseNextResponse
      this.loseNextResponse = false
      return lost ? new Response(null, { status: 502 }) : Response.json(this.view(session))
    }
    if (url.pathname === "/v1/disputes") {
      const session = this.sessions.find((item) => `ch_${item.id}` === url.searchParams.get("charge"))
      return Response.json({ has_more: false, data: session
        ? [{ id: `dp_${session.id}`, charge: `ch_${session.id}`, currency: "usd", amount: PACK.cents + TAX, status: session.dispute }]
        : [] })
    }
    if (url.pathname === "/v1/checkout/sessions") {
      const newestFirst = [...this.sessions].reverse()
      const after = newestFirst.findIndex((item) => item.id === url.searchParams.get("starting_after")) + 1
      const page = newestFirst.slice(after, after + 2)
      return Response.json({ has_more: after + 2 < newestFirst.length, data: page.map((item) => this.view(item)) })
    }
    const session = this.sessions.find((item) => url.pathname === `/v1/checkout/sessions/${item.id}`)
    return session ? Response.json(this.view(session, url.searchParams.get("expand[]") ?? "")) : new Response(null, { status: 404 })
  }

  readonly layer = Stripe.make({
    sales: SALES, apiUrl: "https://stripe.test",
    secretKey: Redacted.make("local"), webhookSecret: Option.some(Redacted.make(SECRET)),
  }, HttpClient.make((request) => Effect.sync(() => {
    const url = new URL(request.url)
    for (const [name, value] of request.urlParams.params) url.searchParams.append(name, Redacted.isRedacted(value) ? "" : value)
    const body = request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : ""
    return HttpClientResponse.fromWeb(request,
      this.respond(request.method, url, request.headers["idempotency-key"], new URLSearchParams(body)))
  })))
}

interface Held {
  ticket: NonNullable<Effect.Success<ReturnType<typeof Recovery.claim>>>
  readonly facts: Parameters<typeof Recovery.apply>[1]
}

/** Moves every stored time into the past, as if `minutes` had passed. */
const pass = (minutes: number, stripe: FakeStripe, held: ReadonlyArray<Held>) =>
  Effect.gen(function* () {
    stripe.now += minutes
    const sql = yield* SqlClient.SqlClient
    const by = sql`make_interval(mins => ${minutes}::int)`
    yield* sql`UPDATE compute_orders SET created_at=created_at-${by},next_check=next_check-${by}`
    yield* sql`UPDATE compute_checkout_sessions SET next_check=next_check-${by}`
    yield* sql`UPDATE compute_receipts SET received_at=received_at-${by}`
    yield* sql`UPDATE compute_ledger SET created_at=created_at-${by}`
    yield* sql`UPDATE compute_audit_progress SET next_check=next_check-${by},started_at=started_at-${by},
      last_page=last_page-${by},last_complete=last_complete-${by},last_reconciled=last_reconciled-${by}`
    for (const item of held) {
      const [at] = yield* sql<{ observed: string }>`SELECT (${item.ticket.observed}::timestamptz-${by})::text AS observed`
      item.ticket = { ...item.ticket, observed: at!.observed }
    }
  })

/** The webhook route without its HTTP shell: verify, store, and (unless the worker dies here) reconcile. */
const deliver = (event: Event, dies: boolean) =>
  Effect.gen(function* () {
    const provider = yield* BillingProvider
    const body = JSON.stringify({ id: event.id, type: event.type, data: { object: event.object() } })
    const at = Math.floor(Date.now() / 1000)
    const signature = yield* Effect.promise(() => computeStripeHmacHex(SECRET, at, body))
    const verified = yield* provider.verifyWebhook(body, `t=${at},v1=${signature}`)
    if (verified.kind === "ignored") return
    expect(yield* Recovery.receive(verified)).toBe(true)
    if (!dies) yield* Effect.ignore(Recovery.reconcile(verified.eventId))
  })

interface Books {
  readonly balance: number
  readonly spendable: number
  readonly frozen: boolean
  readonly ledger: number
  readonly topups: ReadonlyArray<{ readonly session: string; readonly n: number; readonly amount: number }>
}
const books = (person: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [sum] = yield* sql<{ total: number }>`SELECT coalesce(sum(amount_micro_usd),0)::int AS total
      FROM compute_ledger WHERE person_id=${person}::uuid`
    const topups = yield* sql<Books["topups"][number]>`SELECT metadata->>'sessionId' AS session,count(*)::int AS n,
      sum(amount_micro_usd)::int AS amount FROM compute_ledger WHERE kind='topup' AND person_id=${person}::uuid GROUP BY 1`
    const [account] = yield* sql<{ balance: number }>`SELECT balance_micro_usd::int AS balance FROM compute_accounts WHERE person_id=${person}::uuid`
    const frozen = yield* sql`SELECT 1 FROM compute_checkout_sessions WHERE person_id=${person}::uuid AND shortfall_micro_usd>0`
    return {
      balance: account?.balance ?? 0, spendable: yield* Store.balanceOf(person), frozen: frozen.length > 0, ledger: sum!.total, topups,
    } satisfies Books
  })

const run = (seed: number, covered: Set<string>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const dice = random(seed)
    const person = crypto.randomUUID()
    const stripe = new FakeStripe(`s${seed}`)
    const orders: Array<{ readonly id: string; readonly at: number }> = []
    const held: Held[] = []
    const leases: Array<{ readonly id: string; readonly reserved: number }> = []
    const trace: string[] = []
    // With one order, a refund after spending leaves a debt. With several, the others can hide it.
    const most = 1 + dice.below(4)
    let spent = 0
    const did = (action: string, detail = "") => {
      covered.add(action)
      trace.push(detail ? `${action} ${detail}` : action)
    }
    yield* sql`TRUNCATE compute_orders,compute_checkout_sessions,compute_receipts,compute_ledger,compute_accounts,compute_paid_inventory`
    yield* sql`UPDATE compute_audit_progress SET after_id=NULL,started_at=NULL,next_check=now(),last_page=NULL,last_complete=NULL,last_reconciled=NULL`
    yield* sql`DELETE FROM people WHERE github_id=${GITHUB_ID}`
    yield* sql`INSERT INTO people (id,github_id,github_login) VALUES (${person}::uuid,${GITHUB_ID},'model-buyer')`

    const close = (lease: (typeof leases)[number], used: number) =>
      Effect.gen(function* () {
        const before = (yield* books(person)).balance
        expect(yield* Store.cloudLease(person, lease.id, LEASE_SECONDS, used, undefined, SALES)).toBe(200)
        const cost = Math.ceil(lease.reserved * used / LEASE_SECONDS)
        expect((yield* books(person)).balance - before).toBe(lease.reserved - cost)
        spent += cost
        did(used === 0 ? "an unused fork costs nothing" : "spend")
      })

    const reserve = Effect.gen(function* () {
      const id = crypto.randomUUID()
      const before = yield* Store.balanceOf(person)
      if ((yield* Store.cloudLease(person, id, LEASE_SECONDS, null, undefined, SALES)) !== 200) return
      const reserved = before - (yield* Store.balanceOf(person))
      expect(reserved).toBeGreaterThan(0)
      leases.push({ id, reserved })
      did("reserve")
    })

    const step = Effect.gen(function* () {
      const session = dice.pick(stripe.sessions)
      const action = dice.below(19)
      if (action <= 1 && orders.length < most) {
        const id = crypto.randomUUID()
        orders.push({ id, at: stripe.now })
        yield* Recovery.order(id, person, PACK.id, "https://test.invalid/cloud", true)
        did("order")
        if (dice.chance(25)) return did("worker dies before create")
        if (dice.chance(35)) {
          stripe.loseNextResponse = true
          did("create response lost")
        }
        yield* Effect.ignore(Recovery.create(id))
      } else if (action === 2) {
        const id = dice.pick(orders)?.id
        if (id) {
          did("create again")
          yield* Effect.ignore(Effect.all([Recovery.create(id), Recovery.create(id)], { concurrency: 2 }))
        }
      } else if (action <= 5 && session?.status === "open") {
        const outcome = dice.below(4)
        session.status = outcome === 3 ? "expired" : "complete"
        session.paid = outcome < 2
        did(outcome === 3 ? "expire" : outcome === 2 ? "pay by a slow method" : "pay", session.id)
        stripe.emit(outcome === 3 ? "checkout.session.expired" : "checkout.session.completed", session)
      } else if (action === 6 && session?.status === "complete" && !session.paid && !session.failed) {
        session.paid = dice.chance(60)
        session.failed = !session.paid
        did(session.paid ? "slow payment succeeds" : "slow payment fails", session.id)
        stripe.emit(`checkout.session.async_payment_${session.paid ? "succeeded" : "failed"}`, session)
      } else if (action === 7 && session?.paid && session.dispute === "none") {
        session.refunded = Math.min(PACK.cents + TAX, session.refunded + (dice.chance(50) ? 540 : PACK.cents + TAX))
        did("refund", session.id)
        for (const type of ["refund.created", "charge.refunded"]) stripe.emit(type, session)
      } else if (action === 8 && session?.paid) {
        session.dispute = session.dispute === "none" ? "under_review" : dice.chance(50) ? "won" : "lost"
        did(`dispute ${session.dispute}`, session.id)
        stripe.emit(session.dispute === "under_review" ? "charge.dispute.created" : "charge.dispute.closed", session)
      } else if (action <= 11 && stripe.events.length) {
        const event = dice.pick(stripe.events)!
        const dies = dice.chance(30)
        did(dies ? "worker dies after storing an event" : "deliver", event.type)
        yield* deliver(event, dies)
        if (dice.chance(40)) {
          did("deliver twice at once", event.type)
          yield* Effect.all([deliver(event, false), deliver(event, false)], { concurrency: 2 })
        }
      } else if (action === 12) {
        did("scheduled reconcile")
        yield* Recovery.reconcile("")
      } else if (action === 13) {
        const minutes = dice.pick([6, 30, 25 * 60])!
        did(minutes > 1200 ? "a day passes" : "minutes pass")
        yield* pass(minutes, stripe, held)
      } else if (action === 14) {
        stripe.down = !stripe.down
        did(stripe.down ? "stripe goes down" : "stripe comes back")
      } else if (action === 15 && session) {
        // A worker that read Stripe, stalled, and writes only after others have moved on.
        const late = held.pop()
        if (late) {
          did("late write from a stalled worker")
          yield* Recovery.apply(late.ticket, late.facts)
        } else {
          const ticket = yield* Recovery.claim(session.id)
          const facts = yield* Effect.option(Effect.flatMap(BillingProvider, (provider) => provider.inspect(session.id)))
          if (ticket && Option.isSome(facts)) held.push({ ticket, facts: facts.value })
        }
      } else if (action >= 16) {
        // Refunds and disputes can land while a fork holds its reservation.
        const lease = dice.chance(50) ? leases.pop() : undefined
        yield* lease ? close(lease, dice.pick([0, LEASE_SECONDS / 2, LEASE_SECONDS])!) : reserve
      }
    }).pipe(Effect.provide(stripe.layer))

    const check = (when: string) =>
      Effect.gen(function* () {
        const now = yield* books(person)
        const context = `seed ${seed}, ${when}\n${trace.join("\n")}`
        expect(now.balance, context).toBeGreaterThanOrEqual(0)
        expect(now.ledger, context).toBe(now.balance)
        // Credit bought while an earlier refund is still owed cannot be spent until the debt is collected.
        expect(now.spendable, context).toBe(now.frozen ? 0 : now.balance)
        if (now.frozen && now.balance > 0) covered.add("a debt freezes new credit")
        for (const topup of now.topups) {
          expect(topup, context).toMatchObject({ n: 1, amount: PACK.microUsd })
          expect(stripe.sessions.find((item) => item.id === topup.session)?.paid, context).toBe(true)
        }
        return { ...now, context }
      })

    for (let i = 0; i < 45; i++) {
      yield* step
      yield* check(`step ${i}`)
    }

    // Forks end, Stripe recovers and the schedule keeps running. No event is delivered again.
    stripe.down = false
    const buyback = dice.chance(40)
    if (buyback) {
      yield* pass(61, stripe, held)
      yield* Recovery.reconcile("").pipe(Effect.provide(stripe.layer))
      yield* reserve
    }
    for (const lease of leases) yield* close(lease, LEASE_SECONDS)
    if (buyback) {
      did("refund every payment after spending, and lose the events")
      for (const session of stripe.sessions) if (session.paid) session.refunded = PACK.cents + TAX
    }
    // Too old to create again: Stripe may have forgotten the order's key.
    const retried = orders.filter((order) => stripe.now + 61 - order.at < 20 * 60).map((order) => order.id)
    const settle = Effect.gen(function* () {
      for (const minutes of [61, 61, 61, 25 * 60, 61, 61]) {
        yield* pass(minutes, stripe, held)
        yield* Recovery.reconcile("")
      }
      return yield* check("settled")
    }).pipe(Effect.provide(stripe.layer))
    const settled = yield* settle
    const rows = yield* sql<{ id: string; order: string | null; status: string; reversed: number; shortfall: number }>`
      SELECT s.id,o.id::text AS "order",s.status,s.reversed_micro_usd::int AS reversed,s.shortfall_micro_usd::int AS shortfall
      FROM compute_checkout_sessions s LEFT JOIN compute_orders o ON o.session_id=s.id`
    const reviews = yield* sql<{ source: string; reference: string; reason: string }>`SELECT source,reference,reason FROM compute_payment_review`
    const named = (reference: string) => reviews.some((review) => review.reference === reference)
    expect(new Set(stripe.sessions.map((session) => session.order)).size, settled.context).toBe(stripe.sessions.length)
    for (const id of retried) expect(rows.map((row) => row.order), `${id} was not created\n${settled.context}`).toContain(id)
    for (const session of stripe.sessions) {
      const row = rows.find((item) => item.id === session.id)
      const credited = settled.topups.some((topup) => topup.session === session.id)
      // Only an order whose session the worker never learned of may wait for a person.
      expect(credited, `${session.id}\n${settled.context}`).toBe(session.paid && row !== undefined)
      if (!session.paid) continue
      covered.add(credited ? "ends credited" : "ends in review")
      if (!credited) {
        expect(named(session.id) && named(session.order), `${session.id} was paid and nobody owns it\n${settled.context}`).toBe(true)
        continue
      }
      expect(row, settled.context).toMatchObject({ order: session.order, status: "completed" })
      expect(PACK.microUsd - row!.reversed - row!.shortfall, settled.context).toBe(stripe.owed(session))
      if (row!.shortfall > 0) {
        covered.add("ends with a visible shortfall")
        expect(named(session.id), settled.context).toBe(true)
      }
    }
    const reversed = rows.reduce((sum, row) => sum + row.reversed, 0)
    expect(settled.topups.length * PACK.microUsd - reversed - spent, settled.context).toBe(settled.balance)
    const [others] = yield* sql<{ n: number }>`SELECT count(*)::int AS n FROM compute_ledger WHERE person_id<>${person}::uuid`
    expect(others!.n, settled.context).toBe(0)
    // Every stored event is settled or visible, and a settled one no longer asks for a person.
    const open = yield* sql<{ id: string }>`SELECT event_id AS id FROM compute_receipts WHERE handled_at IS NULL`
    for (const event of open) expect(named(event.id), `${event.id} is open and hidden\n${settled.context}`).toBe(true)
    const stale = yield* sql<{ id: string }>`SELECT event_id AS id FROM compute_receipts WHERE handled_at IS NOT NULL AND problem IS NOT NULL`
    expect(stale.map((event) => event.id), settled.context).toEqual([])
    // Another day of the same schedule changes nothing.
    const again = yield* settle
    expect({ balance: again.balance, topups: again.topups.length }, again.context)
      .toEqual({ balance: settled.balance, topups: settled.topups.length })
  })

test("every order Stripe was paid for ends with one top-up or a visible review, whatever fails on the way", async () => {
  const covered = new Set<string>()
  const first = Number(process.env["BILLING_MODEL_SEED"] ?? 1)
  const seeds = Number(process.env["BILLING_MODEL_SEEDS"] ?? 25)
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    for (let seed = first; seed < first + seeds; seed++) yield* run(seed, covered)
  })).pipe(Effect.provide(Layer.orDie(Db.layer("payment-model")))))
  // Other ranges are for searching and replaying.
  if (first !== 1 || seeds !== 25) return
  // A schedule that stopped reaching these would pass by doing nothing.
  expect([...covered].sort()).toEqual(expect.arrayContaining([
    "create response lost", "deliver twice at once", "ends credited", "ends in review", "ends with a visible shortfall",
    "late write from a stalled worker", "refund", "reserve", "slow payment succeeds", "spend", "stripe goes down",
    "worker dies after storing an event", "worker dies before create",
  ]))
}, 120_000)
