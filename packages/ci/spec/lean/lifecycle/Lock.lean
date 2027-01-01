/-!
Exclusive publication of the managed head (`chain/Reconcile.ts`: `lease`, `replaced`).

A writer may publish a replacement only while it holds the lease, before the
lease expires, at the generation it captured and under the current fence. Every
head move advances the generation, so a tip that returns to the same oid
(`A → B → A`) is still a different generation. Each `(epoch, intent)` pair is
replaced at most once; a duplicate delivery is a no-op.

Time is a natural number of ticks. Transport, clocks and storage atomicity are
outside this model.
-/
namespace Lock

structure Lease where
  holder : Nat
  generation : Nat
  expiresAt : Nat
  fence : Nat
  deriving DecidableEq

structure Write where
  writer : Nat
  generation : Nat
  fence : Nat
  epoch : Nat
  intent : Nat
  now : Nat
  deriving DecidableEq

structure World where
  lease : Lease
  published : List (Nat × Nat)
  deriving DecidableEq

def holderMatches (l : Lease) (w : Write) : Bool := w.writer == l.holder
def leaseActive (l : Lease) (w : Write) : Bool := decide (w.now < l.expiresAt)
def genMatches (l : Lease) (w : Write) : Bool := w.generation == l.generation
def notFenced (l : Lease) (w : Write) : Bool := w.fence == l.fence

def authorized (l : Lease) (w : Write) : Bool :=
  holderMatches l w && leaseActive l w && genMatches l w && notFenced l w

def publish (s : World) (w : Write) : World :=
  if authorized s.lease w && !(s.published.contains (w.epoch, w.intent)) then
    { s with published := (w.epoch, w.intent) :: s.published }
  else s

/-- A head move: the same holder keeps the lease, at the next generation. -/
def move (l : Lease) : Lease := { l with generation := l.generation + 1 }

def moves : Nat → Lease → Lease
  | 0, l => l
  | n + 1, l => moves n (move l)

/-- A new holder takes an expired lease under the next fence. -/
def acquire (l : Lease) (holder now ttl : Nat) : Lease :=
  if l.expiresAt ≤ now then ⟨holder, l.generation, now + ttl, l.fence + 1⟩ else l

variable (s : World) (w : Write)

theorem wrong_holder_cannot_write (e : holderMatches s.lease w = false) : publish s w = s := by
  simp [publish, authorized, e]

theorem expired_lease_cannot_write (late : s.lease.expiresAt ≤ w.now) : publish s w = s := by
  simp [publish, authorized, leaseActive, Nat.not_lt.mpr late]

theorem stale_generation_cannot_write (e : w.generation ≠ s.lease.generation) : publish s w = s := by
  simp [publish, authorized, genMatches, e]

theorem fenced_writer_cannot_write (e : w.fence ≠ s.lease.fence) : publish s w = s := by
  simp [publish, authorized, notFenced, e]

theorem moves_generation (n : Nat) (l : Lease) : (moves n l).generation = l.generation + n := by
  induction n generalizing l with
  | zero => rfl
  | succ n ih => simp only [moves, ih, move]; omega

theorem aba_cannot_write (n : Nat) (captured : w.generation = s.lease.generation) :
    publish { s with lease := moves (n + 1) s.lease } w = { s with lease := moves (n + 1) s.lease } := by
  apply stale_generation_cannot_write
  simp only [moves_generation]
  omega

theorem expired_holder_fenced (holder now ttl : Nat) (late : s.lease.expiresAt ≤ now)
    (old : w.fence = s.lease.fence) :
    publish { s with lease := acquire s.lease holder now ttl } w = { s with lease := acquire s.lease holder now ttl } := by
  apply fenced_writer_cannot_write
  simp [acquire, late, old]

theorem live_lease_not_stolen (holder now ttl : Nat) (live : now < s.lease.expiresAt) :
    acquire s.lease holder now ttl = s.lease := by
  simp [acquire, Nat.not_le.mpr live]

theorem duplicate_is_noop (done : (w.epoch, w.intent) ∈ s.published) : publish s w = s := by
  simp [publish, done]

theorem published_requires_authority (changed : publish s w ≠ s) : authorized s.lease w = true := by
  by_cases a : authorized s.lease w = true
  · exact a
  · simp_all [publish]

theorem replaced_at_most_once (w' : Write) (same : (w'.epoch, w'.intent) = (w.epoch, w.intent))
    (changed : publish s w ≠ s) : publish (publish s w) w' = publish s w := by
  apply duplicate_is_noop
  rw [same]
  by_cases c : (authorized s.lease w && !s.published.contains (w.epoch, w.intent)) = true
  · simp only [publish, c, if_true]
    simp
  · exfalso
    apply changed
    simp only [publish, c, Bool.false_eq_true, if_false]

theorem publish_nodup (unique : s.published.Nodup) : (publish s w).published.Nodup := by
  by_cases c : (authorized s.lease w && !s.published.contains (w.epoch, w.intent)) = true
  · simp only [publish, c, if_true]
    simp at c
    exact List.nodup_cons.mpr ⟨c.2, unique⟩
  · simp only [publish, c]
    exact unique

theorem aba_after_two_moves :
    publish ⟨moves 2 ⟨1, 0, 10, 1⟩, []⟩ ⟨1, 0, 1, 0, 7, 5⟩ = ⟨moves 2 ⟨1, 0, 10, 1⟩, []⟩ := by decide
theorem live_writer_publishes :
    publish ⟨⟨1, 0, 10, 1⟩, []⟩ ⟨1, 0, 1, 0, 7, 5⟩ = ⟨⟨1, 0, 10, 1⟩, [(0, 7)]⟩ := by decide

def bits : List Bool := [false, true]

def lease : Lease := ⟨1, 4, 10, 3⟩

/-- One when a replacement is published: each authority flag and a prior replacement, then 0..3 head moves. -/
def vectors : List Nat :=
  (bits.flatMap fun holder =>
  bits.flatMap fun live =>
  bits.flatMap fun gen =>
  bits.flatMap fun current =>
  bits.map fun done =>
    let w : Write := ⟨if holder then 1 else 2, if gen then 4 else 3, if current then 3 else 2, 0, 7,
      if live then 5 else 10⟩
    let s : World := ⟨lease, if done then [(0, 7)] else []⟩
    (publish s w).published.length - s.published.length) ++
  [0, 1, 2, 3].map fun n =>
    let s : World := ⟨moves n lease, []⟩
    (publish s ⟨1, 4, 3, 0, 7, 5⟩).published.length

end Lock
