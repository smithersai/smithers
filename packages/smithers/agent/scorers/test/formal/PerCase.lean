import Std

/- Specification of perCase, combine and grade. A case owns all its numeric
   observations. Partition the named cases, never a case's observations.
   The finite bridge in PerCase.test.ts checks the TypeScript implementation. -/
inductive Outcome where
  | missing | met | below
  deriving DecidableEq

def classify (scores : List Nat) (threshold : Nat) : Outcome :=
  match scores.min? with
  | none => .missing
  | some low => if low < threshold then .below else .met

theorem missing_iff (xs : List Nat) (t : Nat) :
    classify xs t = .missing ↔ xs = [] := by
  unfold classify
  cases h : xs.min? with
  | none => simp [List.min?_eq_none_iff.mp h]
  | some low =>
    have ne : xs ≠ [] := by intro e; simp [e] at h
    by_cases lt : low < t <;> simp [lt, ne]

theorem below_iff (xs : List Nat) (t : Nat) :
    classify xs t = .below ↔ ∃ x ∈ xs, x < t := by
  unfold classify
  cases h : xs.min? with
  | none => simp [List.min?_eq_none_iff.mp h]
  | some low =>
    obtain ⟨member, least⟩ := List.min?_eq_some_iff.mp h
    change (if low < t then Outcome.below else .met) = .below ↔ _
    split
    · exact iff_of_true rfl ⟨low, member, by assumption⟩
    · next hge =>
        refine iff_of_false (by decide) ?_
        rintro ⟨x, hx, lt⟩
        exact hge (Nat.lt_of_le_of_lt (least x hx) lt)

-- Keep a pass with unresolved observations distinct from an undecidable gate.
inductive Verdict where
  | clean | unresolved | undecidable | failed

def gate (cases : List Outcome) (fault : Bool) : Verdict :=
  if .below ∈ cases then .failed
  else if .missing ∈ cases ∧ .met ∉ cases then .undecidable
  else if fault ∨ .missing ∈ cases then .unresolved
  else .clean

def combine : Verdict → Verdict → Verdict
  | .failed, _ | _, .failed => .failed
  | .undecidable, _ | _, .undecidable => .undecidable
  | .unresolved, _ | _, .unresolved => .unresolved
  | .clean, .clean => .clean

def code : Verdict → Nat
  | .clean => 0
  | .failed => 1
  | .undecidable | .unresolved => 5

theorem gate_code (xs : List Outcome) (fault : Bool) :
    code (gate xs fault) =
      if .below ∈ xs then 1 else if fault ∨ .missing ∈ xs then 5 else 0 := by
  unfold gate
  grind [code]

-- Connect the gate's CI status directly to the original samples and thresholds.
abbrev CaseData := List Nat × Nat

def evaluate (cases : List CaseData) (fault : Bool) : Nat :=
  code (gate (cases.map (fun c => classify c.1 c.2)) fault)

theorem failure_iff (cases : List CaseData) (fault : Bool) :
    evaluate cases fault = 1 ↔ ∃ c ∈ cases, ∃ x ∈ c.1, x < c.2 := by
  have finding (xs : List Outcome) : code (gate xs fault) = 1 ↔ .below ∈ xs := by
    rw [gate_code]
    grind
  simp only [evaluate, finding, List.mem_map, below_iff]

theorem clean_iff (cases : List CaseData) (fault : Bool) :
    evaluate cases fault = 0 ↔
      fault = false ∧ ∀ c ∈ cases, c.1 ≠ [] ∧ ∀ x ∈ c.1, c.2 ≤ x := by
  have clean (xs : List Outcome) :
      code (gate xs fault) = 0 ↔ fault = false ∧ .missing ∉ xs ∧ .below ∉ xs := by
    rw [gate_code]
    grind
  simp only [evaluate, clean, List.mem_map, below_iff, missing_iff]
  simp [forall_and]
  grind

theorem unresolved_iff (cases : List CaseData) (fault : Bool) :
    evaluate cases fault = 5 ↔
      (fault = true ∨ ∃ c ∈ cases, c.1 = []) ∧ ∀ c ∈ cases, ∀ x ∈ c.1, c.2 ≤ x := by
  have unresolved (xs : List Outcome) :
      code (gate xs fault) = 5 ↔ (fault = true ∨ .missing ∈ xs) ∧ .below ∉ xs := by
    rw [gate_code]
    grind
  simp only [evaluate, unresolved, List.mem_map, missing_iff, below_iff]
  simp

theorem combine_code (a b : Verdict) :
    code (combine a b) =
      if code a = 1 ∨ code b = 1 then 1 else if code a = 5 ∨ code b = 5 then 5 else 0 := by
  cases a <;> cases b <;> decide

-- The tag can change when only one side is unmeasured. The exit code cannot.
theorem partition_code (xs ys : List Outcome) (f g : Bool) :
    code (gate (xs ++ ys) (f || g)) = code (combine (gate xs f) (gate ys g)) := by
  rw [combine_code, gate_code, gate_code, gate_code]
  simp only [List.mem_append, Bool.or_eq_true]
  grind

def tag : Verdict → String
  | .clean | .unresolved => "Passed"
  | .undecidable => "Inconclusive"
  | .failed => "Failed"

-- Symbols 0..2 are scores in half points, 3 is a fault. Add 4 for case B.
def wordsUpTo : Nat → List (List Nat)
  | 0 => [[]]
  | n + 1 => [] :: (List.range 8).flatMap (fun x => (wordsUpTo n).map (x :: ·))

def main : IO Unit := do
  for word in wordsUpTo 3 do
    let scores := fun k => (word.filter (fun x => x / 4 == k && x % 4 != 3)).map (· % 4)
    let fault := word.any (fun x => x % 4 == 3)
    for a in [0:3] do
      for b in [0:3] do
        let x := classify (scores 0) a
        let y := classify (scores 1) b
        let grouped := gate [x, y] fault
        let separate := combine (gate [x] fault) (gate [y] fault)
        IO.println s!"[{word},{a},{b},\"{tag grouped}\",\"{tag separate}\",{code grouped}]"
