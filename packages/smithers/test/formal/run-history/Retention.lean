import Lean

namespace RunHistory
/-- Encoded NDJSON sizes, including the newline charged by production. -/
def trim (count budget : Nat) : List Nat → List Nat
  | [] => []
  | x :: xs => if (x :: xs).length ≤ count ∧ (x :: xs).sum ≤ budget
    then x :: xs else trim count budget xs

theorem trim_bounds (count budget : Nat) (xs : List Nat) :
    (trim count budget xs).length ≤ count ∧ (trim count budget xs).sum ≤ budget := by
  induction xs with
  | nil => simp [trim]
  | cons x xs ih =>
    simp only [trim]
    split
    next h => exact h
    next => exact ih

theorem trim_identity (count budget : Nat) (xs : List Nat)
    (h : xs.length ≤ count ∧ xs.sum ≤ budget) : trim count budget xs = xs := by
  cases xs with
  | nil => rfl
  | cons x xs => exact if_pos h

/-- Trimming never invents or reorders a record. -/
theorem trim_suffix (count budget : Nat) (xs : List Nat) :
    ∃ pre, pre ++ trim count budget xs = xs := by
  induction xs with
  | nil => exact ⟨[], rfl⟩
  | cons x xs ih =>
    simp only [trim]
    split
    next => exact ⟨[], rfl⟩
    next =>
      obtain ⟨pre, hp⟩ := ih
      exact ⟨x :: pre, by simp [hp]⟩

def retain (count budget : Nat) (sizes : List Nat) : List Nat :=
  sizes.foldl (fun queue size => trim count budget (queue ++ [size])) []

theorem retain_suffix (count budget : Nat) (sizes : List Nat) :
    ∃ pre, pre ++ retain count budget sizes = sizes := by
  suffices h : ∀ (input queue : List Nat), ∃ pre,
      pre ++ input.foldl (fun q size => trim count budget (q ++ [size])) queue =
        queue ++ input by
    simpa [retain] using h sizes []
  intro input
  induction input with
  | nil => intro queue; exact ⟨[], by simp⟩
  | cons x xs ih =>
    intro queue
    obtain ⟨a, ha⟩ := trim_suffix count budget (queue ++ [x])
    obtain ⟨b, hb⟩ := ih (trim count budget (queue ++ [x]))
    refine ⟨a ++ b, ?_⟩
    simp only [List.foldl_cons, List.append_assoc, hb]
    rw [← List.append_assoc, ha]
    simp

theorem retain_bounds (count budget : Nat) (sizes : List Nat) :
    (retain count budget sizes).length ≤ count ∧ (retain count budget sizes).sum ≤ budget := by
  suffices h : ∀ (input queue : List Nat),
      queue.length ≤ count ∧ queue.sum ≤ budget →
      (input.foldl (fun q size => trim count budget (q ++ [size])) queue).length ≤ count ∧
      (input.foldl (fun q size => trim count budget (q ++ [size])) queue).sum ≤ budget by
    exact h sizes [] (by simp)
  intro input
  induction input with
  | nil => intro queue h; exact h
  | cons x xs ih =>
    intro queue _
    exact ih _ (trim_bounds count budget (queue ++ [x]))
end RunHistory


namespace RunHistory
/-- A single execution's bounded watermark model. Identity/ancestry and the
    128-entry map bound are explicitly outside this abstraction. -/
structure Evidence where
  generation : Nat
  active : Bool
  deriving DecidableEq

def gap (s : Evidence) (generation : Nat) : Evidence :=
  { generation := max s.generation generation, active := false }

def schedule (s : Evidence) (generation : Nat) : Evidence :=
  if generation < s.generation then s else { generation, active := true }

theorem gap_clears (s : Evidence) (generation : Nat) :
    (gap s generation).active = false := rfl

theorem gap_monotone (s : Evidence) (generation : Nat) :
    s.generation ≤ (gap s generation).generation := Nat.le_max_left _ _

theorem stale_cannot_resurrect (s : Evidence) (generation old : Nat)
    (h : old < max s.generation generation) :
    (schedule (gap s generation) old).active = false := by
  simp [schedule, gap, h]

theorem current_can_recover (s : Evidence) (generation : Nat) :
    (schedule (gap s generation) (max s.generation generation)).active = true := by
  simp [schedule, gap]
end RunHistory

namespace RunHistory
/-- Immutable newest-first replay model, without an allocation-cost claim. -/
def appendEvent (history : List Nat) (event : Nat) := event :: history

theorem replay_append_order (history : List Nat) (event : Nat) :
    (appendEvent history event).reverse = history.reverse ++ [event] := by
  simp [appendEvent]

theorem replay_append_count (history : List Nat) (event : Nat) :
    (appendEvent history event).length = history.length + 1 := by
  simp [appendEvent]

/-- UTF-16 code-unit page splitting preserves even split surrogate units. -/
theorem page_reconstruction (units : List Nat) (offset : Nat) :
    units.take offset ++ units.drop offset = units := List.take_append_drop offset units
/-- Identities already committed, in replay order. A failed transaction does
    not publish its tentative append. This models one producer per identity. -/
def settle (seen : List Nat) (key : Nat) (commit : Bool) : List Nat :=
  if commit && !(seen.contains key) then seen ++ [key] else seen

theorem abort_retry (seen : List Nat) (key : Nat) :
    settle (settle seen key false) key true = settle seen key true := by
  simp [settle]

theorem duplicate_commit (seen : List Nat) (key : Nat) :
    settle (settle seen key true) key true = settle seen key true := by
  by_cases h : key ∈ seen <;> simp [settle, h]

theorem fresh_commit (seen : List Nat) (key : Nat) (fresh : key ∉ seen) :
    settle seen key true = seen ++ [key] := by
  simp [settle, fresh]

theorem transaction_preserves_unique (seen : List Nat) (key : Nat)
    (commit : Bool) (unique : seen.Nodup) : (settle seen key commit).Nodup := by
  by_cases h : key ∈ seen <;> cases commit <;> simp [settle, h, unique, List.nodup_append]
  intro a ha eq
  exact h (eq ▸ ha)
end RunHistory

-- Audited kernel dependencies; standard Lean logical axioms are allowed.
#print axioms RunHistory.trim_bounds
#print axioms RunHistory.trim_identity
#print axioms RunHistory.trim_suffix
#print axioms RunHistory.retain_suffix
#print axioms RunHistory.retain_bounds
#print axioms RunHistory.gap_clears
#print axioms RunHistory.gap_monotone
#print axioms RunHistory.stale_cannot_resurrect
#print axioms RunHistory.current_can_recover
#print axioms RunHistory.replay_append_order
#print axioms RunHistory.replay_append_count
#print axioms RunHistory.page_reconstruction
#print axioms RunHistory.abort_retry
#print axioms RunHistory.duplicate_commit
#print axioms RunHistory.fresh_commit
#print axioms RunHistory.transaction_preserves_unique

def main (args : List String) : IO Unit := do
  match args with
  | "epoch" :: operations =>
    let final := operations.foldl (fun (s : RunHistory.Evidence) (op : String) =>
      if op.startsWith "g" then RunHistory.gap s (op.drop 1).toString.toNat!
      else RunHistory.schedule s (op.drop 1).toString.toNat!) { generation := 0, active := false }
    IO.println s!"{final.generation},{final.active}"
  | "replay" :: events =>
    let final := (events.map String.toNat!).foldl RunHistory.appendEvent []
    IO.println (String.intercalate "," (final.reverse.map toString))
  | count :: budget :: sizes =>
    let result := RunHistory.retain count.toNat! budget.toNat! (sizes.map String.toNat!)
    IO.println (String.intercalate "," (result.map toString))
  | _ => throw (IO.userError "usage: retention count budget sizes... | epoch gN sN... | replay events...")
