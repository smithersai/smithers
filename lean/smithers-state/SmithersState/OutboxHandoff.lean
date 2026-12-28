/-!
# Outbox: one offline write, across changes of leader and lost answers

A model of one queued write in the device outbox, and of the server that
receives it.

Source read (`main` at 7eca534f72):

* `packages/effect-tanstack-db/src/Outbox.ts`: the send claim (`claim`,
  `inFlight`), the `Retry` path, and `takeBack` (`withdraw`, `handoff`).
* `apps/mvp/src/outbox.vibe`, `apps/mvp/src/outboxAdmission.vibe`: how the app
  uses it.

`handoff` means here what it means in that API: the person takes a write back
into another durable home, such as a draft. It is parked first, so it is never
sent. The leading tab changing is `leaderMoved`.

The model is an abstraction written by hand. Nothing here is extracted from,
or run against, the TypeScript. `readings.json` holds a digest of `claim` and
`takeBack` as they were read, and `check.mjs` fails when one changes. It follows
one write under one idempotency key. A send is atomic in the model, which matches the permit
that keeps `withdraw` out while a send is in flight. Leadership is exclusive
by assumption; the Web Lock that enforces it is not modelled. Nor are a write
held for a sign-in (401), one sealed for another principal, one deferred while the
storage cannot be read, or one an upgrade parked: each is `waiting` or absent here.

The server either deduplicates by idempotency key (`idem = true`) or applies
every delivery (`idem = false`).
`ShardServer.accepted_once` proves the deduplicating case for the deployed shard
sequencer.

Self contained: Lean 4 core only, no proof placeholders or additional axioms.
-/

namespace SmithersState.OutboxHandoff

/-- A counter that only needs to tell zero, one and more than one apart. -/
inductive Count where
  | zero
  | one
  | many
  deriving DecidableEq, Repr

def Count.succ : Count → Count
  | .zero => .one
  | .one => .many
  | .many => .many

def Count.atMostOne : Count → Bool
  | .many => false
  | _ => true

/-- An invariant of every step is an invariant of every run. -/
theorem foldl_inv {σ ε : Type} (f : σ → ε → σ) (P : σ → Prop)
    (hstep : ∀ s e, P s → P (f s e)) : ∀ (es : List ε) (s : σ), P s → P (es.foldl f s) := by
  intro es
  induction es with
  | nil =>
    intro s h
    exact h
  | cons e es ih =>
    intro s h
    exact ih (f s e) (hstep s e h)

/-- Where the device believes the write is. -/
inductive Phase where
  /-- Stored durably, waiting to be sent, by whichever tab leads. -/
  | waiting
  /-- The server acknowledged it. -/
  | sent
  /-- The server refused it for good; its optimistic rows rolled back. -/
  | refused
  /-- `withdraw` took it back; its optimistic rows rolled back. -/
  | withdrawn
  /-- `handoff` took it back; it waits, never sent, for `accept` to store its copy. -/
  | parked
  /-- `accept` stored its copy, and the outbox deleted the write. -/
  | handedOff
  deriving DecidableEq, Repr

structure Write where
  phase : Phase
  /-- How many times the server applied the write. -/
  server : Count
  /-- A send was started at least once. The shipped outbox keeps no such marker. -/
  attempted : Bool
  deriving DecidableEq, Repr

def Write.init : Write := { phase := Phase.waiting, server := Count.zero, attempted := false }

inductive Event where
  /-- Delivered, applied, acknowledged. -/
  | sendAcked
  /-- Delivered and applied; the answer was lost (network, deadline, 5xx). The outbox sees `Retry`. -/
  | sendLost
  /-- Never reached the server. The outbox sees `Retry`. -/
  | sendDropped
  /-- The server refused it for good. -/
  | sendRefused
  /-- The leading tab died after the server applied the write; the stored write survives. -/
  | leaderDied
  /-- Leadership moved to another tab, or the app reloaded. -/
  | leaderMoved
  /-- The person took the write back. -/
  | withdraw
  /-- The person took the write back into a new home, such as a draft. -/
  | handoff
  /-- That home stored its copy. -/
  | accepted
  deriving DecidableEq, Repr

/-- One delivery reaching the server. -/
def deliver (idem : Bool) (server : Count) : Count :=
  match idem, server with
  | true, .zero => .one
  | true, n => n
  | false, n => n.succ

/-- `takeBack`, into phase `to`. `guarded = false` is the shipped rule: a waiting
write may be taken back. `guarded = true` is a stricter rule: only a write never
yet sent may be. -/
def takeBack (guarded : Bool) (to : Phase) (w : Write) : Write :=
  match guarded, w.attempted with
  | true, true => w
  | _, _ => { w with phase := to }

def step (idem guarded : Bool) (w : Write) (e : Event) : Write :=
  match w.phase, e with
  | .waiting, .sendAcked => { phase := Phase.sent, server := deliver idem w.server, attempted := true }
  | .waiting, .sendLost => { phase := Phase.waiting, server := deliver idem w.server, attempted := true }
  | .waiting, .sendDropped => { w with attempted := true }
  | .waiting, .sendRefused => { w with phase := Phase.refused, attempted := true }
  | .waiting, .leaderDied => { phase := Phase.waiting, server := deliver idem w.server, attempted := true }
  | .waiting, .leaderMoved => w
  | .waiting, .withdraw => takeBack guarded .withdrawn w
  | .waiting, .handoff => takeBack guarded .parked w
  | .parked, .accepted => { w with phase := Phase.handedOff }
  | _, _ => w

/-! ## Delivery -/

theorem idem_step (guarded : Bool) (w : Write) (e : Event) :
    w.server.atMostOne = true → (step true guarded w e).server.atMostOne = true := by
  cases w with
  | mk phase server attempted =>
    cases guarded <;> cases phase <;> cases server <;> cases attempted <;> cases e <;> decide

/-- **Applied at most once.** Against a server that deduplicates by
idempotency key, no sequence of resends, lost answers, leader deaths and
changes, handoffs and withdrawals applies the write twice. -/
theorem applied_at_most_once (guarded : Bool) (es : List Event) :
    (es.foldl (step true guarded) Write.init).server.atMostOne = true :=
  foldl_inv (step true guarded) (fun w => w.server.atMostOne = true) (idem_step guarded) es
    Write.init rfl

/-- Witness: the same resend applies the write twice when the server does not
deduplicate. The outbox alone does not give exactly once. -/
theorem resend_duplicates_without_dedup :
    ([Event.sendLost, Event.sendAcked].foldl (step false false) Write.init).server
      = Count.many := rfl

def sentInv (w : Write) : Bool :=
  match w.phase, w.server with
  | .sent, .zero => false
  | _, _ => true

theorem sent_step (idem guarded : Bool) (w : Write) (e : Event) :
    sentInv w = true → sentInv (step idem guarded w e) = true := by
  cases w with
  | mk phase server attempted =>
    cases idem <;> cases guarded <;> cases phase <;> cases server <;> cases attempted <;>
      cases e <;> decide

/-- A write the device shows as sent was applied by the server. -/
theorem sent_was_applied (idem guarded : Bool) (es : List Event) :
    sentInv (es.foldl (step idem guarded) Write.init) = true :=
  foldl_inv (step idem guarded) (fun w => sentInv w = true) (sent_step idem guarded) es
    Write.init rfl

/-- A change of leader changes nothing about the write: it stays stored, with its key. -/
theorem leader_move_keeps_write (idem guarded : Bool) (w : Write) :
    step idem guarded w Event.leaderMoved = w := by
  cases w with
  | mk phase server attempted => cases phase <;> rfl

/-- A write that is sent, refused, withdrawn or handed off never changes again. -/
theorem settled_absorbs (idem guarded : Bool) (w : Write) (e : Event)
    (h : w.phase ≠ Phase.waiting) (h' : w.phase ≠ Phase.parked) : step idem guarded w e = w := by
  cases w with
  | mk phase server attempted =>
    cases phase <;> cases e <;> first | rfl | exact absurd rfl h | exact absurd rfl h'

/-- **A write taken back is never sent.** Once it is not waiting it never waits again,
and nothing after that reaches the server. -/
theorem taken_back_never_sent (idem guarded : Bool) (es : List Event) (w : Write)
    (h : w.phase ≠ Phase.waiting) :
    (es.foldl (step idem guarded) w).phase ≠ Phase.waiting
      ∧ (es.foldl (step idem guarded) w).server = w.server := by
  refine foldl_inv (step idem guarded)
    (fun x => x.phase ≠ Phase.waiting ∧ x.server = w.server) ?_ es w ⟨h, rfl⟩
  intro x e hx
  cases x with
  | mk phase server attempted =>
    cases phase <;> cases e <;> first
      | exact absurd rfl hx.1
      | exact ⟨(by intro c; cases c), hx.2⟩

/-! ## Taking a write back -/

/-- Witness, under the shipped rule: the server applied the write, its answer
was lost, and the person then withdrew it. `takeBack` refuses only a write in
flight or one already answered, so the device rolls the rows back and reports
"The write was withdrawn before it was sent." The server holds it. -/
theorem withdraw_after_lost_answer :
    [Event.sendLost, Event.withdraw].foldl (step true false) Write.init
      = { phase := Phase.withdrawn, server := Count.one, attempted := true } := rfl

/-- The same after a leader died mid-send and another tab took over. -/
theorem withdraw_after_leader_death :
    [Event.leaderDied, Event.leaderMoved, Event.withdraw].foldl (step true false) Write.init
      = { phase := Phase.withdrawn, server := Count.one, attempted := true } := rfl

/-- The same through `handoff`: a draft holds a copy of a write the server has.
Sending the draft as a new write applies it again under a new key. -/
theorem handoff_after_lost_answer :
    [Event.sendLost, Event.handoff, Event.accepted].foldl (step true false) Write.init
      = { phase := Phase.handedOff, server := Count.one, attempted := true } := rfl

def takenBack : Phase → Bool
  | .withdrawn => true
  | .parked => true
  | .handedOff => true
  | _ => false

def takenBackInv (w : Write) : Bool :=
  match takenBack w.phase, w.attempted, w.server with
  | true, _, .zero => true
  | true, _, _ => false
  | false, false, .zero => true
  | false, false, _ => false
  | false, true, _ => true

theorem guarded_step (idem : Bool) (w : Write) (e : Event) :
    takenBackInv w = true → takenBackInv (step idem true w e) = true := by
  cases w with
  | mk phase server attempted =>
    cases idem <;> cases phase <;> cases server <;> cases attempted <;> cases e <;> decide

theorem takenBackInv_sound (w : Write) :
    takenBackInv w = true → takenBack w.phase = true → w.server = Count.zero := by
  cases w with
  | mk phase server attempted =>
    cases phase <;> cases server <;> cases attempted <;> decide

/-- **Taken back means never applied**, under the stricter rule: when only a write
never yet sent may be taken back, one that was withdrawn, parked or handed off
reached no server. -/
theorem guarded_take_back_never_applied (idem : Bool) (es : List Event)
    (h : takenBack (es.foldl (step idem true) Write.init).phase = true) :
    (es.foldl (step idem true) Write.init).server = Count.zero :=
  takenBackInv_sound _
    (foldl_inv (step idem true) (fun w => takenBackInv w = true) (guarded_step idem) es
      Write.init rfl)
    h

end SmithersState.OutboxHandoff
