namespace Guidance

-- Entries are (declaration index, edit count) after eligibility filtering.
abbrev Entry := Nat × Nat

def choose (a b : Entry) := if a.2 ≤ b.2 then a else b

def best (first : Entry) (rest : List Entry) := rest.foldl choose first

theorem tie (i j cost : Nat) : choose (i, cost) (j, cost) = (i, cost) := by
  simp [choose]

theorem minimum (first : Entry) (rest : List Entry) :
    best first rest ∈ first :: rest ∧
    ∀ c ∈ first :: rest, (best first rest).2 ≤ c.2 := by
  induction rest generalizing first with
  | nil => simp [best]
  | cons next tail ih =>
    have h := ih (choose first next)
    change best (choose first next) tail ∈ first :: next :: tail ∧
      ∀ c ∈ first :: next :: tail, (best (choose first next) tail).2 ≤ c.2
    have left : (choose first next).2 ≤ first.2 := by unfold choose; split <;> omega
    have right : (choose first next).2 ≤ next.2 := by unfold choose; split <;> omega
    constructor
    · rcases List.mem_cons.mp h.1 with eq | mem
      · rw [eq]
        unfold choose
        split <;> simp
      · exact List.mem_cons_of_mem _ (List.mem_cons_of_mem _ mem)
    · intro c hc
      have bound := h.2 (choose first next) (by simp)
      simp only [List.mem_cons] at hc
      rcases hc with rfl | rfl | mem
      · exact Nat.le_trans bound left
      · exact Nat.le_trans bound right
      · exact h.2 _ (List.mem_cons_of_mem _ mem)

def selected : List Entry → Option Nat
  | [] => none
  | a :: rest => some (best a rest).1

#print axioms tie
#print axioms minimum
end Guidance
