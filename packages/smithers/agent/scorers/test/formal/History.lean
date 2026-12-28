import Std

/- Quantified specification lemmas, not a proof of the TypeScript implementation.
   Bridge tests execute this file and compare its finite verdict table to production.
   Severity: Passed = 0, Inconclusive = 1, Failed = 2. -/
def combineSeverity (a b : Nat) : Nat := max a b

theorem combine_assoc (a b c : Nat) :
    combineSeverity (combineSeverity a b) c = combineSeverity a (combineSeverity b c) := by
  simp only [combineSeverity]
  omega

theorem failure_dominates (a : Nat) (ha : a ≤ 2) : combineSeverity 2 a = 2 := by
  simp only [combineSeverity]
  omega

theorem inconclusive_cannot_pass (a : Nat) : 1 ≤ combineSeverity 1 a := by
  simp only [combineSeverity]
  omega

-- A hunk's consumed plus remaining lines stay equal to its declared size.
-- This is the count invariant exercised by the generated complete/truncated hunks.
theorem consume_conserves (used remaining total : Nat)
    (balanced : used + remaining = total) (positive : 0 < remaining) :
    (used + 1) + (remaining - 1) = total := by omega

theorem unfinished_not_complete (used remaining total : Nat)
    (balanced : used + remaining = total) (positive : 0 < remaining) : used < total := by omega

-- Inclusive integer threshold specification; decimal floating-point remains a bridge test.
def passes (count budget : Nat) : Bool := decide (count ≤ budget)
theorem exact_budget_passes (n : Nat) : passes n n = true := by simp [passes]
theorem over_budget_fails (n : Nat) : passes (n + 1) n = false := by simp [passes]

-- Canonical length framing retains every payload in a structured representation.
-- This does not claim a proof of JS string framing or of the digest implementation.
def frame (xs : List (List Nat)) : List (Nat × List Nat) := xs.map (fun x => (x.length, x))
theorem unframe_roundtrip (xs : List (List Nat)) : (frame xs).map Prod.snd = xs := by
  simp [frame, List.map_map, Function.comp_def]
theorem frame_injective (xs ys : List (List Nat)) (h : frame xs = frame ys) : xs = ys := by
  have hh := congrArg (List.map Prod.snd) h
  simpa only [unframe_roundtrip] using hh

-- A single identity's claim is an optional timestamp. A transaction either
-- commits its claim and observation together or leaves this state unchanged.
-- This is a specification of atomicity, not a proof of the SQL transaction.
def recordClaim (state : Option Nat) (stamp : Nat) : Option Nat :=
  match state with
  | none => some stamp
  | some old => some old

def pruneClaim (state : Option Nat) (cutoff : Nat) : Option Nat :=
  state.bind (fun stamp => if stamp < cutoff then none else some stamp)

theorem record_idempotent (state : Option Nat) (stamp : Nat) :
    recordClaim (recordClaim state stamp) stamp = recordClaim state stamp := by
  cases state <;> rfl

theorem first_commit_wins (first retry : Nat) :
    recordClaim (recordClaim none first) retry = some first := by rfl

theorem retained_at_cutoff (stamp : Nat) :
    pruneClaim (some stamp) stamp = some stamp := by simp [pruneClaim]

theorem expired_can_replay (stamp cutoff retry : Nat) (expired : stamp < cutoff) :
    recordClaim (pruneClaim (some stamp) cutoff) retry = some retry := by
  simp [pruneClaim, expired, recordClaim]

theorem retained_blocks_replay (stamp cutoff retry : Nat) (retained : cutoff ≤ stamp) :
    recordClaim (pruneClaim (some stamp) cutoff) retry = some stamp := by
  simp [pruneClaim, show ¬ stamp < cutoff by omega, recordClaim]

-- Backtick fence close transitions, after a valid opener was recognized.
def closeFence (opened run : Nat) (clean : Bool) : Nat :=
  if clean && decide (opened ≤ run) then 0 else opened

theorem short_fence_retained (opened run : Nat) (shorter : run < opened) (clean : Bool) :
    closeFence opened run clean = opened := by
  simp [closeFence, show ¬ opened ≤ run by omega]

theorem info_cannot_close (opened run : Nat) : closeFence opened run false = opened := by
  simp [closeFence]

theorem sufficient_clean_closes (opened run : Nat) (longEnough : opened ≤ run) :
    closeFence opened run true = 0 := by simp [closeFence, longEnough]

-- Executable model vectors consumed by the explicit proof runner and Vitest.
def main : IO Unit := do
  let mut rows : Array String := #[]
  for a in [0:3] do
    for b in [0:3] do
      for c in [0:3] do
        rows := rows.push s!"[{a},{b},{c},{combineSeverity (combineSeverity a b) c}]"
  let mut replay : Array String := #[]
  for stamp in [0:4] do
    for cutoff in [0:5] do
      let retained := pruneClaim (some stamp) cutoff
      let removed := if retained.isNone then 1 else 0
      replay := replay.push s!"[{stamp},{cutoff},{removed}]"
  let mut fences : Array String := #[]
  for opened in [3:8] do
    for run in [0:10] do
      for clean in [0:2] do
        fences := fences.push s!"[{opened},{run},{clean},{closeFence opened run (clean == 1)}]"
  let mut hunks : Array String := #[]
  for removed in [0:6] do
    for added in [0:6] do
      hunks := hunks.push s!"[{removed},{added},{removed + added}]"
  let alphabet : Array (List Nat) := #[[], [58], [0], [55357, 56832]]
  let mut framing : Array String := #[]
  for a in alphabet do
    for b in alphabet do
      for c in alphabet do
        let members := (frame [a, b, c]).map (fun (n, codes) =>
          "[" ++ String.intercalate "," ((n :: codes).map toString) ++ "]")
        framing := framing.push ("[" ++ String.intercalate "," members ++ "]")
  IO.println ("{\"severity\":[" ++ String.intercalate "," rows.toList ++
    "],\"replay\":[" ++ String.intercalate "," replay.toList ++ "],\"fences\":[" ++ String.intercalate "," fences.toList ++ "],\"hunks\":[" ++ String.intercalate "," hunks.toList ++
    "],\"framing\":[" ++ String.intercalate "," framing.toList ++ "]}")
