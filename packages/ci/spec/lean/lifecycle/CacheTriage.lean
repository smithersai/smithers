/-!
Dual-layer cache triage (`chain/CacheTriage.ts`).

Both layers, the strict Bazel layer and the classifier, feed one triage. A
catastrophic signal quarantines its keys before anything may read them again,
removes any silence covering its target, opens a reconciliation and never
writes a silence. A non-catastrophic signal under a valid silence is counted as
passive telemetry and its investigation is suppressed; execution and reuse are
unaffected. Without a silence the first distinct commit opens an investigation,
a recurring pattern asks for a judgment, and only an `inherent` judgment writes
a silence.

`silenced` means an active rule matches the signal's source, kind, target,
cause and current scope. `recurring` means the signal adds a second or later
distinct accepted commit. Scope digests and the judgment transport are outside
this model.
-/
namespace CacheTriage

inductive Source where
  | strictBazel
  | classifier
  deriving DecidableEq

structure Event where
  source : Source
  catastrophic : Bool
  silenced : Bool
  recurring : Bool
  inherent : Bool
  deriving DecidableEq

inductive Action where
  | quarantine | unsilence | reconcile | suppress | telemetry | investigate | judge | silence | reuse
  deriving DecidableEq

def handleEvent (e : Event) : List Action :=
  if e.catastrophic then
    .quarantine :: (if e.silenced then [.unsilence] else []) ++ [.reconcile, .telemetry]
  else if e.silenced then [.telemetry, .suppress, .reuse]
  else if e.recurring then .telemetry :: .judge :: (if e.inherent then [.silence] else []) ++ [.reuse]
  else [.telemetry, .investigate, .reuse]

/-- Whether a silence covers the target after the event. -/
def silenceAfter (e : Event) : Bool :=
  if e.catastrophic then false
  else e.silenced || (e.recurring && e.inherent)

variable (e : Event)

theorem source_independent (s : Source) : handleEvent { e with source := s } = handleEvent e := rfl

theorem catastrophic_quarantines_first (h : e.catastrophic = true) :
    (handleEvent e).head? = some .quarantine := by
  simp [handleEvent, h]

theorem catastrophic_bypasses_silence (h : e.catastrophic = true) : .suppress ∉ handleEvent e := by
  obtain ⟨_, _, silenced, _, _⟩ := e
  subst h
  cases silenced <;> simp [handleEvent]

theorem catastrophic_never_read (h : e.catastrophic = true) : .reuse ∉ handleEvent e := by
  obtain ⟨_, _, silenced, _, _⟩ := e
  subst h
  cases silenced <;> simp [handleEvent]

theorem catastrophic_never_silences (h : e.catastrophic = true) :
    .silence ∉ handleEvent e ∧ silenceAfter e = false := by
  obtain ⟨_, _, silenced, _, _⟩ := e
  subst h
  cases silenced <;> simp [handleEvent, silenceAfter]

theorem catastrophic_reconciles (h : e.catastrophic = true) : .reconcile ∈ handleEvent e := by
  obtain ⟨_, _, silenced, _, _⟩ := e
  subst h
  cases silenced <;> simp [handleEvent]

theorem catastrophic_lifts_silence (h : e.catastrophic = true) (s : e.silenced = true) :
    .unsilence ∈ handleEvent e := by
  simp [handleEvent, h, s]

theorem quarantine_iff_catastrophic : .quarantine ∈ handleEvent e ↔ e.catastrophic = true := by
  obtain ⟨_, catastrophic, silenced, recurring, inherent⟩ := e
  cases catastrophic <;> cases silenced <;> cases recurring <;> cases inherent <;> simp [handleEvent]

theorem benign_silence_respected (c : e.catastrophic = false) (s : e.silenced = true) :
    handleEvent e = [.telemetry, .suppress, .reuse] ∧ silenceAfter e = true := by
  simp [handleEvent, silenceAfter, c, s]

theorem telemetry_always : .telemetry ∈ handleEvent e := by
  obtain ⟨_, catastrophic, silenced, recurring, inherent⟩ := e
  cases catastrophic <;> cases silenced <;> cases recurring <;> cases inherent <;> simp [handleEvent]

theorem silence_requires_inherent_recurrence (h : .silence ∈ handleEvent e) :
    e.catastrophic = false ∧ e.silenced = false ∧ e.recurring = true ∧ e.inherent = true := by
  obtain ⟨_, catastrophic, silenced, recurring, inherent⟩ := e
  cases catastrophic <;> cases silenced <;> cases recurring <;> cases inherent <;> simp_all [handleEvent]

theorem reconcile_iff_catastrophic : .reconcile ∈ handleEvent e ↔ e.catastrophic = true := by
  obtain ⟨_, catastrophic, silenced, recurring, inherent⟩ := e
  cases catastrophic <;> cases silenced <;> cases recurring <;> cases inherent <;> simp [handleEvent]

theorem strict_reorg_example :
    handleEvent ⟨.strictBazel, true, true, true, true⟩ = [.quarantine, .unsilence, .reconcile, .telemetry] := by
  decide

def bit : Action → Nat
  | .quarantine => 1
  | .unsilence => 2
  | .reconcile => 4
  | .suppress => 8
  | .telemetry => 16
  | .investigate => 32
  | .judge => 64
  | .silence => 128
  | .reuse => 256

def bits : List Bool := [false, true]

/-- The action set as a bit mask, plus 512 when a silence covers the target afterwards. -/
def vectors : List Nat :=
  [Source.strictBazel, Source.classifier].flatMap fun source =>
  bits.flatMap fun catastrophic =>
  bits.flatMap fun silenced =>
  bits.flatMap fun recurring =>
  bits.map fun inherent =>
    let e : Event := ⟨source, catastrophic, silenced, recurring, inherent⟩
    (handleEvent e).foldl (fun mask a => mask + bit a) 0 + 512 * (silenceAfter e).toNat

end CacheTriage
