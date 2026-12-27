import Std

/- Whole-millisecond validated retry receipts. Fractional timer tolerance is
   covered by JavaScript tests, not this natural-number contract. -/
namespace Retry

def accepted (total discarded : Nat) (current measured : Bool) :=
  current && measured && decide (discarded ≤ total)

def valid (total discarded : Nat) (current measured : Bool) :=
  !measured || accepted total discarded current measured

theorem untimed_valid (t d : Nat) (c : Bool) :
    valid t d c false = true ∧ accepted t d c false = false := by
  simp [valid, accepted]

def slow (total discarded budget : Nat) (current measured : Bool) :=
  accepted total discarded current measured && decide (budget ≤ total)

theorem measured_only (t d : Nat) (c m : Bool) :
    accepted t d c m = true → c = true ∧ m = true ∧ d ≤ t := by
  simp [accepted, and_assoc]

theorem budget_iff (t d b : Nat) (c m : Bool) :
    slow t d b c m = true ↔ accepted t d c m = true ∧ b ≤ t := by
  simp [slow]

theorem remembered_not_timed (t d b : Nat) : slow t d b false true = false := by
  simp [slow, accepted]

theorem timer_does_not_choose_budget (t d b : Nat) (h : d ≤ t) :
    slow t d b true true = decide (b ≤ t) := by
  simp [slow, accepted, h]

end Retry

#print axioms Retry.untimed_valid
#print axioms Retry.measured_only
#print axioms Retry.budget_iff
#print axioms Retry.remembered_not_timed
#print axioms Retry.timer_does_not_choose_budget

open Retry

def main : IO Unit := do
  for total in [0, 1, 99, 100, 101, 1000] do
    for discarded in [0, 1, 100, 1001] do
      for budget in [1, 100, 1000] do
        for c in [false, true] do
          for m in [false, true] do
            IO.println s!"{total} {discarded} {budget} {c} {m} {valid total discarded c m} {accepted total discarded c m} {slow total discarded budget c m}"
