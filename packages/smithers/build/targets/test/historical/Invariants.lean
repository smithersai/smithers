import Std

namespace HistoricalTargets

def closed (edges : List (Nat × Nat)) (selected : List Nat) : Bool :=
  edges.all fun e => !selected.contains e.1 || selected.contains e.2

def includes (owned selected : List Nat) : Bool :=
  owned.all fun n => selected.contains n

-- Soundness of the executable bridge check: an accepted observation really
-- includes each immediate prerequisite of each selected target.
theorem closed_sound (edges : List (Nat × Nat)) (selected : List Nat)
    (h : closed edges selected = true) (edge : Nat × Nat)
    (he : edge ∈ edges) (hs : edge.1 ∈ selected) : edge.2 ∈ selected := by
  have hall := List.all_eq_true.mp h edge he
  simp only [List.contains_eq_mem] at hall
  simpa [hs] using hall

theorem includes_sound (owned selected : List Nat)
    (h : includes owned selected = true) (n : Nat) (hn : n ∈ owned) : n ∈ selected := by
  have hall := List.all_eq_true.mp h n hn
  simpa using hall

-- Together with closed_sound this extends to every finite dependency path.
inductive Reach (edges : List (Nat × Nat)) : Nat → Nat → Prop where
 | refl (n) : Reach edges n n
 | step {a b c} : (a,b) ∈ edges → Reach edges b c → Reach edges a c

theorem path_preserved (edges : List (Nat × Nat)) (selected : List Nat)
    (h : closed edges selected = true) {a b : Nat}
    (path : Reach edges a b) (ha : a ∈ selected) : b ∈ selected := by
  induction path with
  | refl => exact ha
  | step edge _ ih => exact ih (closed_sound edges selected h _ edge ha)

#print axioms closed_sound
#print axioms includes_sound
#print axioms path_preserved
end HistoricalTargets

namespace HistoricalUpload
structure State where
 bytes : Nat
 rejected : Bool
 retained : Nat
 deriving DecidableEq, Repr

def append (s : State) (chunk bound : Nat) : State :=
 if s.rejected then s
 else if bound < s.bytes + chunk then ⟨s.bytes + chunk, true, 0⟩
 else ⟨s.bytes + chunk, false, s.retained + chunk⟩

theorem rejected_sticky (s : State) (chunk bound : Nat) (h : s.rejected = true) :
 append s chunk bound = s := by simp [append, h]

theorem overflow_discards (s : State) (chunk bound : Nat)
 (h : s.rejected = false) (over : bound < s.bytes + chunk) :
 (append s chunk bound).retained = 0 ∧ (append s chunk bound).rejected = true := by
 simp [append, h, over]

theorem accepted_bound (s : State) (chunk bound : Nat)
 (h : s.rejected = false) (under : ¬ bound < s.bytes + chunk) :
 (append s chunk bound).bytes ≤ bound := by
 simp [append, h, under]
 omega

#print axioms rejected_sticky
#print axioms overflow_discards
#print axioms accepted_bound
end HistoricalUpload
