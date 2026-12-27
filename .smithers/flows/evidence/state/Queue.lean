import Std

/- Seconds since workflow creation. A cancelled runnerless job may have
   started at any time after its creation; only a shared minute bucket may
   be reported when that uncertainty changes the earliest possible start. -/
namespace Queue

def claim (first possible : Nat) : Bool :=
  decide (min first possible / 60 = first / 60)

theorem bucket_sound (first possible : Nat) (h : claim first possible = true) :
    first / 60 * 60 ≤ min first possible ∧ min first possible < first / 60 * 60 + 60 := by
  simp only [claim, decide_eq_true_eq] at h
  omega

theorem earlier_minute_rejected (first possible : Nat)
    (h : possible / 60 < first / 60) : claim first possible = false := by
  simp only [claim, decide_eq_false_iff_not]
  omega

theorem later_uncertainty_preserves (first possible : Nat)
    (h : first ≤ possible) : claim first possible = true := by
  simp [claim, Nat.min_eq_left h]

end Queue

#print axioms Queue.bucket_sound
#print axioms Queue.earlier_minute_rejected
#print axioms Queue.later_uncertainty_preserves

open Queue

def main : IO Unit := do
  for first in [0, 59, 60, 61, 119, 120, 121, 499] do
    for possible in [0, 59, 60, 61, 119, 120, 121, 499] do
      IO.println s!"{first} {possible} {claim first possible}"
