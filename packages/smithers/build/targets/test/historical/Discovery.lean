namespace Discovery

/-- none leaves the enclosing decision alone, some true excludes the path. -/
def fold (initial : Bool) (rules : List (Option Bool)) :=
  rules.foldl (fun current rule => rule.getD current) initial

def visible (closed : Bool) (rules : List (Option Bool)) : Bool :=
  !closed && !(fold false rules)

theorem last_match (rs : List (Option Bool)) (b : Bool) :
    visible false (rs ++ [some b]) = !b := by
  simp [visible, fold, List.foldl_append]

theorem no_match (closed : Bool) (rs : List (Option Bool)) :
    visible closed (rs ++ [none]) = visible closed rs := by
  simp [visible, fold, List.foldl_append]

theorem ancestor_closed (rs : List (Option Bool)) :
    visible true rs = false := by simp [visible]

/-- Observations include the initial count and the count after each event. -/
def bounded (limit : Nat) (levels : List Nat) : Bool :=
  levels.all fun n => decide (n ≤ limit)

theorem bound_at_every_event (limit : Nat) (levels : List Nat)
    (h : bounded limit levels = true) (n : Nat) (atEvent : n ∈ levels) :
    n ≤ limit := by
  simp [bounded, List.all_eq_true] at h
  exact h n atEvent

theorem combine_batches (limit : Nat) (left right : List Nat) :
    bounded limit (left ++ right) = (bounded limit left && bounded limit right) := by
  simp [bounded, List.all_append]

#print axioms last_match
#print axioms no_match
#print axioms ancestor_closed
#print axioms bound_at_every_event
#print axioms combine_batches
end Discovery
