import Std

/- Parameterized safety contracts, not a proof that the TypeScript implementation
   refines the model. bridge.node.test.mjs compares executable model outputs. -/
namespace BuildCliHistorical

def admitsFrame (known samePipe valid : Bool) : Bool := known && samePipe && valid

theorem frame_requires_same_pipe (known valid : Bool) :
    admitsFrame known false valid = false := by simp [admitsFrame]

theorem frame_requires_known_file (samePipe valid : Bool) :
    admitsFrame false samePipe valid = false := by simp [admitsFrame]

def retainTimer (ms : Nat) : Option Nat := if ms < 86400000 then some ms else none

theorem retained_timer_bounded (ms value : Nat) (h : retainTimer ms = some value) :
    value < 86400000 := by
  unfold retainTimer at h
  split at h <;> simp_all

/- Each accepted multi-path append stays within the argv budget. An oversize
   singleton is intentionally permitted by production, and excluded here. -/
def fits (used size limit : Nat) : Bool := used + size ≤ limit

theorem append_within_budget (used size limit : Nat) (h : fits used size limit = true) :
    used + size ≤ limit := by simpa [fits] using h

theorem overflow_requires_new_batch (used size limit : Nat) (h : limit < used + size) :
    fits used size limit = false := by simp [fits]; omega

def remaining (budget elapsed : Nat) : Nat := budget - elapsed

theorem remaining_bounded (budget elapsed : Nat) : remaining budget elapsed ≤ budget := by
  unfold remaining; omega

theorem exhausted_is_zero (budget elapsed : Nat) (h : budget ≤ elapsed) :
    remaining budget elapsed = 0 := by unfold remaining; omega

/- The counter is per action, therefore changing content keys cannot erase the
   next scheduled probe. The model takes only the action streak as input. -/
def recovery (limit streak : Nat) : Bool × Nat :=
  if streak ≥ limit then (true, 0) else (false, streak + 1)

theorem recovery_bounds (limit streak : Nat) (_h : streak ≤ limit) :
    (recovery limit streak).2 ≤ limit := by unfold recovery; split <;> simp_all <;> omega

def streakAfter : Nat → Nat
  | 0 => 0
  | n + 1 => (recovery 8 (streakAfter n)).2

theorem recovery_periodic (steps : Nat) : streakAfter steps = steps % 9 := by
  induction steps with
  | zero => rfl
  | succ steps ih =>
    simp only [streakAfter, ih]
    unfold recovery
    split <;> simp_all <;> omega

theorem recovery_probes_at_limit (limit : Nat) : recovery limit limit = (true, 0) := by
  simp [recovery]

theorem recovery_skips_below_limit (limit streak : Nat) (h : streak < limit) :
    recovery limit streak = (false, streak + 1) := by
  have hn : ¬ streak ≥ limit := by omega
  simp [recovery, hn]

/- Fail-closed assertion validation: the status vocabulary is finite. -/
def assertionValid (status : String) : Bool :=
  ["passed", "failed", "skipped", "pending", "todo", "disabled"].contains status

def assertionPass (status : String) : Bool := assertionValid status && status != "failed"

theorem failed_never_passes : assertionPass "failed" = false := by decide

theorem unknown_never_passes (status : String) (h : assertionValid status = false) :
    assertionPass status = false := by simp [assertionPass, h]

/- Independent executable greedy path partition over byte costs. -/
def partitionCosts (limit : Nat) : List Nat → List Nat → Nat → List (List Nat)
  | [], batch, _ => if batch.isEmpty then [] else [batch]
  | size :: rest, batch, used =>
    if !batch.isEmpty && used + size > limit then
      batch :: partitionCosts limit rest [size] size
    else partitionCosts limit rest (batch ++ [size]) (used + size)

theorem partition_conserves (limit : Nat) (sizes : List Nat) (batch : List Nat) (used : Nat) :
    (partitionCosts limit sizes batch used).flatten = batch ++ sizes := by
  induction sizes generalizing batch used with
  | nil =>
    cases batch <;> simp [partitionCosts]
  | cons size rest ih =>
    simp only [partitionCosts]
    split <;> simp [List.flatten, ih, List.append_assoc]

def pathBatches (sizes : List Nat) (limit : Nat) : List (List Nat) :=
  partitionCosts limit sizes [] 0

theorem path_batches_conserve_all_costs (sizes : List Nat) (limit : Nat) :
    (pathBatches sizes limit).flatten = sizes := by
  simpa [pathBatches] using partition_conserves limit sizes [] 0

/- Scanning reference bin selection, independent of production heap mechanics. -/
structure Bin where
  weight : Nat := 0
  items : List Nat := []
  deriving Repr, Inhabited

def scanBins (weights : List Nat) (jobs cap : Nat) : List (List Nat) := Id.run do
  if weights.isEmpty then return []
  let count := max (min jobs weights.length) ((weights.length + cap - 1) / cap)
  let mut bins := Array.replicate count ({} : Bin)
  for (weight, item) in weights.zipIdx do
    let mut best : Option Nat := none
    for i in [:bins.size] do
      if bins[i]!.items.length < cap then
        match best with
        | none => best := some i
        | some b => if bins[i]!.weight < bins[b]!.weight then best := some i
    if let some b := best then
      bins := bins.set! b { weight := bins[b]!.weight + weight, items := bins[b]!.items ++ [item] }
  return bins.toList.map (·.items)

/- Thousands groups: first has 1–3 digits and every subsequent group has
   exactly three. Decimal precision and finite IEEE-754 conversion stay outside
   this model. -/
def groupingValid (lengths : List Nat) : Bool :=
  match lengths with
  | [] => false
  | first :: rest => (1 ≤ first && first ≤ 3) && rest.all (· == 3)

theorem malformed_first_group_rejected (first : Nat) (rest : List Nat)
    (h : first = 0 ∨ 3 < first) : groupingValid (first :: rest) = false := by
  simp [groupingValid]
  omega

theorem accepted_tail_groups_are_three (first : Nat) (rest : List Nat)
    (h : groupingValid (first :: rest) = true) : rest.all (· == 3) = true := by
  simp [groupingValid] at h
  simpa using h.2

/- Stream acceptance checks decoded byte count, chunk count, and an identity
   content-length when present. Transport ownership and cancellation are tested
   in actual runtime integration; they are not claimed by these theorems. -/
def streamAccept (sizes : List Nat) (limit chunks : Nat) (declared : Option Nat) : Bool :=
  decide (sizes.sum ≤ limit) && decide (sizes.length ≤ chunks) &&
    match declared with
    | none => true
    | some n => decide (n ≤ limit ∧ sizes.sum = n)

theorem accepted_stream_bytes_bounded (sizes : List Nat) (limit chunks : Nat)
    (declared : Option Nat) (h : streamAccept sizes limit chunks declared = true) :
    sizes.sum ≤ limit := by
  simp only [streamAccept, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.1.1

theorem accepted_stream_chunks_bounded (sizes : List Nat) (limit chunks : Nat)
    (declared : Option Nat) (h : streamAccept sizes limit chunks declared = true) :
    sizes.length ≤ chunks := by
  simp only [streamAccept, Bool.and_eq_true, decide_eq_true_eq] at h
  exact h.1.2

theorem truncated_stream_rejected (sizes : List Nat) (limit chunks declared : Nat)
    (h : sizes.sum ≠ declared) : streamAccept sizes limit chunks (some declared) = false := by
  simp [streamAccept, h]

/- Search-path anchoring model: lexical path resolution itself is delegated to
   the host and tested through real processes. This proves that once relative
   entries are anchored, another package directory cannot re-anchor them. -/
inductive SearchEntry where
  | empty
  | absolute (path : String)
  | relative (path : String)
  deriving Repr

def anchorEntry (root : String) : SearchEntry → Option SearchEntry
  | .empty => none
  | .absolute path => some (.absolute path)
  | .relative path => some (.absolute (root ++ "/" ++ path))

def anchorEntries (root : String) (entries : List SearchEntry) : List SearchEntry :=
  entries.filterMap (anchorEntry root)

theorem anchored_path_independent_of_later_cwd (first second : String) (entries : List SearchEntry) :
    anchorEntries second (anchorEntries first entries) = anchorEntries first entries := by
  induction entries with
  | nil => simp [anchorEntries]
  | cons entry rest ih =>
    cases entry <;> simp_all [anchorEntries, anchorEntry]

/- A Bool tags one recognized line ending: true=CRLF, false=LF. Ordinary
   content and Markdown recognition stay outside this normalization model. -/
def normalizeEndings (endings : List Bool) : List Bool := endings.map (fun _ => false)

theorem normalized_endings_idempotent (endings : List Bool) :
    normalizeEndings (normalizeEndings endings) = normalizeEndings endings := by
  simp [normalizeEndings, List.map_map]

theorem normalization_preserves_line_count (endings : List Bool) :
    (normalizeEndings endings).length = endings.length := by simp [normalizeEndings]

end BuildCliHistorical

private def nums (s : String) : List Nat :=
  if s.isEmpty then [] else (s.splitOn ",").map (fun x => x.toNat!)
private def render (xs : List (List Nat)) : String :=
  String.intercalate ";" (xs.map (fun x => String.intercalate "," (x.map toString)))

def main : IO Unit := do
  let input ← IO.getStdin
  let output ← IO.getStdout
  repeat
    let line ← input.getLine
    if line.isEmpty then break
    let fields := line.trimAscii.toString.splitOn " "
    match fields with
    | ["endings", encoded] =>
      let endings := encoded.toList.map (· == 'C')
      let normalized := BuildCliHistorical.normalizeEndings endings
      output.putStrLn (String.ofList (normalized.map fun x => if x then 'C' else 'L'))
    | ["anchor", root, encoded] =>
      let entries := (encoded.splitOn ",").map fun s =>
        if s == "e" then BuildCliHistorical.SearchEntry.empty
        else if s.startsWith "a" then .absolute (s.drop 1).toString
        else .relative (s.drop 1).toString
      let anchored := BuildCliHistorical.anchorEntries root entries
      output.putStrLn (String.intercalate ";" (anchored.map fun e =>
        match e with | .absolute p => p | _ => "INVALID"))
    | ["stream", limit, chunks, declared, sizes] =>
      output.putStrLn (toString (BuildCliHistorical.streamAccept (nums sizes) limit.toNat! chunks.toNat! declared.toNat?))
    | ["group", lengths] => output.putStrLn (toString (BuildCliHistorical.groupingValid (nums lengths)))
    | ["paths", costs] => output.putStrLn (render (BuildCliHistorical.pathBatches (nums costs) 32768))
    | ["bins", jobs, cap, weights] => output.putStrLn (render (BuildCliHistorical.scanBins (nums weights) jobs.toNat! cap.toNat!))
    | ["budget", budget, elapsed] => output.putStrLn (toString (BuildCliHistorical.remaining budget.toNat! elapsed.toNat!))
    | ["probe", streak] =>
      let result := BuildCliHistorical.recovery 8 streak.toNat!
      output.putStrLn s!"{result.1},{result.2}"
    | ["frame", known, pipe, valid] =>
      output.putStrLn (toString (BuildCliHistorical.admitsFrame (known == "1") (pipe == "1") (valid == "1")))
    | _ => throw (IO.userError "invalid bridge command")
