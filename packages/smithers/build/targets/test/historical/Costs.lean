namespace Costs

def buffer (cap bytes : Nat) := min cap (bytes + 1)

theorem bound (cap bytes : Nat) (positive : 0 < cap) :
    0 < buffer cap bytes ∧ buffer cap bytes ≤ cap ∧ buffer cap bytes ≤ bytes + 1 := by
  unfold buffer
  omega

theorem room_for_eof (cap bytes : Nat) (h : bytes < cap) :
    buffer cap bytes = bytes + 1 := by
  unfold buffer
  omega

def budget (cap : Nat) (sizes : List Nat) :=
    (sizes.map (buffer cap)).sum

theorem budget_bound (cap : Nat) (sizes : List Nat) :
    budget cap sizes ≤ sizes.sum + sizes.length := by
  induction sizes with
  | nil => simp [budget]
  | cons n ns ih =>
      simp only [budget, List.map_cons, List.sum_cons, List.length_cons] at *
      unfold buffer at *
      omega

def newKeys (known requests : List Nat) :=
  (requests.filter fun x => !known.contains x).eraseDups

theorem repeated (known requests : List Nat) (h : ∀ x ∈ requests, x ∈ known) :
    newKeys known requests = [] := by
  have noNew : requests.filter (fun x => !known.contains x) = [] := by
    apply List.filter_eq_nil_iff.mpr
    intro x hx
    simp [h x hx]
  unfold newKeys
  rw [noNew]
  rfl

#print axioms bound
#print axioms room_for_eof
#print axioms budget_bound
#print axioms repeated
end Costs
set_option maxRecDepth 4096
