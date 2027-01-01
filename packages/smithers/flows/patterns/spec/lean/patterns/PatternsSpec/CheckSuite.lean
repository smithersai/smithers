/-! The reducer sees one classified Boolean per declared check. Missing rows
and tolerated failures both count against a quorum. -/
namespace PatternsSpec.CheckSuite

inductive Strategy where
  | allPass | majority | anyPass

/-- Arithmetic used by CheckSuite.verdict, after classification. -/
def accepts (results : List Bool) : Strategy → Prop
  | .allPass => results.length > 0 ∧ results.count true = results.length
  | .majority => results.count true * 2 > results.length ∧ results.length > 0
  | .anyPass => results.count true > 0

/-- Independent minimum pass count, including the empty-suite convention. -/
def quorum (total : Nat) : Strategy → Nat
  | .allPass => max 1 total
  | .majority => total / 2 + 1
  | .anyPass => 1

theorem accepts_iff_quorum (results : List Bool) (strategy : Strategy) :
    accepts results strategy ↔ quorum results.length strategy ≤ results.count true := by
  have bound : results.count true ≤ results.length := List.count_le_length
  cases strategy <;> simp only [accepts, quorum] <;> omega

/-- Adding a missing or failed check can never turn a rejection into a pass. -/
theorem failure_preserves_rejection (results : List Bool) (strategy : Strategy)
    (h : ¬ accepts results strategy) : ¬ accepts (false :: results) strategy := by
  rw [accepts_iff_quorum] at h ⊢
  cases strategy <;> simp [quorum] at h ⊢ <;> omega

end PatternsSpec.CheckSuite
