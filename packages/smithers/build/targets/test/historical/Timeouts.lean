import Std

namespace HistoricalTimeouts

-- Arithmetic on validated durations; this does not model JS parsing or timers.
-- Generated examples compare these definitions with production plan payloads.
inductive Unit where
 | ms | s | m | h
 deriving DecidableEq, Repr

def scale : Unit → Nat
 | .ms => 1
 | .s => 1000
 | .m => 60000
 | .h => 3600000

def milliseconds (n : Nat) (unit : Unit) : Nat := n * scale unit
def defaultMs : Nat := 1800000
def maximumMs : Nat := 86400000
def lower : Option (Nat × Unit) → Nat
 | none => defaultMs
 | some (n, unit) => milliseconds n unit

def admitted (n : Nat) (unit : Unit) : Bool :=
 decide (1 ≤ milliseconds n unit ∧ milliseconds n unit ≤ maximumMs)

theorem omitted_default : lower none = defaultMs := by rfl

theorem declared_preserved (n : Nat) (unit : Unit) :
 lower (some (n, unit)) = milliseconds n unit := by rfl

theorem conversion_additive (a b : Nat) (unit : Unit) :
 milliseconds (a + b) unit = milliseconds a unit + milliseconds b unit := by
 simp [milliseconds, Nat.add_mul]

theorem equivalent_units (a b : Nat) (u v : Unit)
 (h : milliseconds a u = milliseconds b v) :
 lower (some (a, u)) = lower (some (b, v)) := by
 exact h

theorem admitted_range (n : Nat) (unit : Unit) (h : admitted n unit = true) :
 1 ≤ lower (some (n, unit)) ∧ lower (some (n, unit)) ≤ maximumMs := by
 simpa [admitted, lower] using h

theorem zero_refused (unit : Unit) : admitted 0 unit = false := by
 simp [admitted, milliseconds]

#print axioms omitted_default
#print axioms declared_preserved
#print axioms conversion_additive
#print axioms equivalent_units
#print axioms admitted_range
#print axioms zero_refused
end HistoricalTimeouts
