import { Inbox } from "@smthrs/notifications"
import { it } from "@smthrs/testing/Vitest"
import { Schema } from "effect"
import { describe, expect } from "vitest"

const VersionInt = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50 }))
const Act = Inbox.Act
const people = ["ana", "ben", "cy", "dee"] as const
const Person = Schema.Literals(people)

describe("@smthrs/notifications Inbox CRDT fuzz", () => {
  it.fuzz(
    "Inbox.ack is commutative, idempotent, and monotone across arbitrary device act sequences",
    [
      VersionInt,
      Schema.Array(Schema.Tuple([Act, VersionInt])).check(Schema.isMinLength(1), Schema.isMaxLength(16))
    ],
    ([version, acts]) => {
      const base: Inbox.Versions = {
        version,
        readVersion: 0,
        dismissedVersion: 0,
        hiddenVersion: 0
      }

      // Apply in forward order vs reverse order vs duplicated
      let fwd = base
      for (const [act, v] of acts) {
        const next = Inbox.ack(fwd, act, v)
        // Monotonicity: version watermarks never decrease
        expect(next.readVersion).toBeGreaterThanOrEqual(fwd.readVersion)
        expect(next.dismissedVersion).toBeGreaterThanOrEqual(fwd.dismissedVersion)
        expect(next.hiddenVersion).toBeGreaterThanOrEqual(fwd.hiddenVersion)
        // Idempotency: re-applying the exact same act/version changes nothing
        expect(Inbox.ack(next, act, v)).toEqual(next)
        fwd = next
      }

      let rev = base
      for (let i = acts.length - 1; i >= 0; i--) {
        const [act, v] = acts[i]!
        rev = Inbox.ack(rev, act, v)
      }

      // Commutativity: any delivery order across devices yields identical final notice state
      expect(fwd).toEqual(rev)
      expect(Inbox.isOpen(fwd)).toBe(Inbox.isOpen(rev))
      expect(Inbox.isUnread(fwd)).toBe(Inbox.isUnread(rev))
      expect(Inbox.isHidden(fwd)).toBe(Inbox.isHidden(rev))
      return true
    }
  )

  it.fuzz(
    "Inbox.route tells each reader once by its first watch, never a muted or unpermitted one, and always the launcher",
    [
      Inbox.RunState,
      Schema.NullOr(Person),
      Schema.Array(Schema.Struct({ principal: Person, level: Inbox.Level })).check(Schema.isMaxLength(10)),
      Schema.Array(Person)
    ],
    ([state, launcher, watchers, readers]) => {
      const mayRead = (principal: string) => readers.some((reader) => reader === principal)
      const route = (gate?: (principal: string) => boolean) =>
        Inbox.route({ launcher: launcher ?? undefined, state, watchers, mayRead: gate })

      for (const [gate, permitted] of [[mayRead, mayRead], [undefined, () => true]] as const) {
        const deliveries = route(gate)
        const told = deliveries.map(({ recipient }) => recipient)
        expect(new Set(told).size).toBe(told.length)
        for (const person of people) {
          const delivery = deliveries.find(({ recipient }) => recipient === person)
          const level = watchers.find(({ principal }) => principal === person)?.level
          if (person === launcher) {
            expect(delivery).toEqual(
              permitted(person) ? { recipient: person, mine: true, state, quiet: false } : undefined
            )
          } else {
            expect(delivery).toEqual(
              permitted(person) && level !== undefined && level !== "muted"
                ? {
                  recipient: person,
                  mine: false,
                  state: state === "needs_you" ? "waiting" : state,
                  quiet: level === "attention"
                }
                : undefined
            )
          }
        }
        expect(told.every((recipient) => people.some((person) => person === recipient))).toBe(true)
      }
      return true
    }
  )
})
