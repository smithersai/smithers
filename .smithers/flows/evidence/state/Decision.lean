import Std

/- Final release check with one reference and one dependent check.
   Times are positive milliseconds, zero denotes a missing identity.
   Input receipts have already passed adapter validation. -/
namespace Decision

structure Row where
  atMs : Nat
  status : Nat -- 0 pass, 1 fail, 2 pending, 3 partial
  subject : Nat

def fresh (now ttl : Nat) (r : Row) : Bool :=
  decide (r.atMs ≤ now) && decide (now - r.atMs < ttl)

theorem fresh_window (now ttl : Nat) (r : Row) :
    fresh now ttl r = true ↔ r.atMs ≤ now ∧ now < r.atMs + ttl := by
  simp [fresh]
  omega

def passed (now ttl : Nat) (r : Row) := fresh now ttl r && r.status == 0
def failed (now ttl : Nat) (r : Row) := fresh now ttl r && r.status == 1

-- The reader subtracts excluded passes from all passes. The specification
-- counts the matching dependent only after establishing a usable reference.
def progress (a b known same : Bool) : Nat :=
  let excludedRef := a && !known
  let excludedDep := b && !(a && known && same)
  a.toNat + b.toNat - (excludedRef.toNat + excludedDep.toNat)

theorem progress_spec (a b known same : Bool) :
    progress a b known same = (if a && known then 1 + (b && same).toNat else 0) := by
  cases a <;> cases b <;> cases known <;> cases same <;> decide

def count (now ttl : Nat) (a b : Row) :=
  progress (passed now ttl a) (passed now ttl b) (a.subject != 0) (a.subject == b.subject)

theorem rollback (now ttl : Nat) (a b : Row) (h : now < a.atMs) :
    count now ttl a b = 0 ∧ failed now ttl a = false := by
  simp [count, progress_spec, passed, failed, fresh, Nat.not_le.mpr h]

theorem full_count (now ttl : Nat) (a b : Row) :
    count now ttl a b = 2 ↔
    passed now ttl a ∧ a.subject ≠ 0 ∧ passed now ttl b ∧ a.subject = b.subject := by
  unfold count
  rw [progress_spec]
  split <;> simp_all [Bool.toNat] <;> grind

def verdict (blocked allPass known same : Bool) :=
  if blocked then "blocked" else if allPass && known && same then "verified" else "unknown"

theorem verified_iff_full (a b known same blocked : Bool) :
    verdict blocked (a && b) known same = "verified" ↔
    blocked = false ∧ progress a b known same = 2 := by
  cases a <;> cases b <;> cases known <;> cases same <;> cases blocked <;> decide

def rows : List Row :=
  [1001, 1000, 901, 900].flatMap fun atMs =>
    (List.range 4).flatMap fun status =>
      (List.range 3).map fun subject => ⟨atMs, status, subject⟩

end Decision

open Decision

def main : IO Unit := do
  for a in rows do
    for b in rows do
      let blocked := failed 1000 100 a || failed 1000 100 b
      let ok := passed 1000 100 a && passed 1000 100 b
      let result := verdict blocked ok (a.subject != 0) (a.subject == b.subject)
      IO.println s!"{a.atMs} {a.status} {a.subject} {b.atMs} {b.status} {b.subject} {count 1000 100 a b} {result}"

#print axioms Decision.fresh_window
#print axioms Decision.progress_spec
#print axioms Decision.rollback
#print axioms Decision.full_count
#print axioms Decision.verified_iff_full
