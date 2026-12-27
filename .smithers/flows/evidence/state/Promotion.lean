import Std

/- A manifest flag denotes a record already satisfying identity, version,
   executable and dependency checks. Integrity flags compare tagged and exact
   records. Channel selection and semver rollback are outside this model. -/
namespace Promotion

def promote (tagged exact integrity : List Bool) :=
  tagged.all id && exact.all id && integrity.all id

theorem promotion_iff (a b c : List Bool) :
    promote a b c = true ↔
    (∀ x ∈ a, x = true) ∧ (∀ x ∈ b, x = true) ∧ (∀ x ∈ c, x = true) := by
  simp [promote, and_assoc]

theorem missing_exact (a b c : List Bool) (h : false ∈ b) : promote a b c = false := by
  apply Bool.eq_false_iff.mpr
  intro ok
  have all := ((promotion_iff a b c).mp ok).2.1
  have bad := all false h
  contradiction

theorem integrity_required (a b c : List Bool) (h : false ∈ c) : promote a b c = false := by
  apply Bool.eq_false_iff.mpr
  intro ok
  have all := ((promotion_iff a b c).mp ok).2.2
  have bad := all false h
  contradiction

end Promotion

#print axioms Promotion.promotion_iff
#print axioms Promotion.missing_exact
#print axioms Promotion.integrity_required

open Promotion

def main : IO Unit := do
  for mask in List.range 512 do
    let bits := (List.range 9).map fun i => (mask / 2^i) % 2 == 1
    IO.println s!"{mask} {promote (bits.take 3) ((bits.drop 3).take 3) (bits.drop 6)}"
