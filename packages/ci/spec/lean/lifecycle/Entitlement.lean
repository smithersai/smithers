/-!
Two-tier release entitlement (`factory/Eligibility.ts`, `factory/Training.ts`).

Tier 1 always runs every check. Tier 2 may omit predicted-pass checks on the
speculative unsafe head only when its stratum is certified, the Wilson support
reaches 268 distinct caught failing changes (the bound at 99.00%), inputs have
not drifted (PSI at most 0.250, here in thousandths), no incident is open, the
stage is not a release and the requested confidence is below 100%. Anything else
fails open to the full prioritized set. The safe head never reads this.

The other reasons the implementation fails open (kill switch, invalid or stale
model, no Brier skill) hold fixed at their permissive values here.
-/
namespace Entitlement

def supportRequired : Nat := 268
def driftLimit : Nat := 250

structure Input where
  tier2Certified : Bool
  support : Nat
  psiMilli : Nat
  activeIncident : Bool
  releaseStage : Bool
  confidenceBps : Nat
  deriving DecidableEq

inductive Plan where
  | full
  | omit
  deriving DecidableEq

def canOmit (i : Input) : Bool :=
  i.tier2Certified && decide (supportRequired ≤ i.support) && decide (i.psiMilli ≤ driftLimit) &&
    !i.activeIncident && !i.releaseStage && decide (i.confidenceBps < 10000)

def plan (i : Input) : Plan := if canOmit i then .omit else .full

variable (i : Input)

theorem low_support_fails_open (low : i.support < 268) : plan i = .full := by
  simp [plan, canOmit, supportRequired, Nat.not_le.mpr low]

theorem drift_fails_open (drifted : 250 < i.psiMilli) : plan i = .full := by
  simp [plan, canOmit, driftLimit, Nat.not_le.mpr drifted]

theorem incident_fails_open (open_ : i.activeIncident = true) : plan i = .full := by
  simp [plan, canOmit, open_]

theorem release_fails_open (release : i.releaseStage = true) : plan i = .full := by
  simp [plan, canOmit, release]

theorem full_confidence_fails_open (full : 10000 ≤ i.confidenceBps) : plan i = .full := by
  simp [plan, canOmit, Nat.not_lt.mpr full]

theorem uncertified_fails_open (e : i.tier2Certified = false) : plan i = .full := by
  simp [plan, canOmit, e]

theorem omit_iff :
    plan i = .omit ↔
    i.tier2Certified = true ∧ 268 ≤ i.support ∧ i.psiMilli ≤ 250 ∧ i.activeIncident = false ∧
    i.releaseStage = false ∧ i.confidenceBps < 10000 := by
  unfold plan
  split
  · next h =>
    simp only [canOmit, supportRequired, driftLimit, Bool.and_eq_true, decide_eq_true_eq,
      Bool.not_eq_true'] at h
    simp only [true_iff]
    exact ⟨h.1.1.1.1.1, h.1.1.1.1.2, h.1.1.1.2, h.1.1.2, h.1.2, h.2⟩
  · next h =>
    simp only [canOmit, supportRequired, driftLimit, Bool.and_eq_true, decide_eq_true_eq,
      Bool.not_eq_true'] at h
    simp only [reduceCtorEq, false_iff]
    intro ⟨a, b, c, d, e, f⟩
    exact h ⟨⟨⟨⟨⟨a, b⟩, c⟩, d⟩, e⟩, f⟩

theorem more_support_keeps_omit (extra : Nat) (h : plan i = .omit) :
    plan { i with support := i.support + extra } = .omit := by
  have ⟨a, b, c, d, e, f⟩ := (omit_iff i).mp h
  exact (omit_iff _).mpr ⟨a, Nat.le_trans b (Nat.le_add_right _ _), c, d, e, f⟩

theorem boundary_268 : plan ⟨true, 268, 250, false, false, 9900⟩ = .omit := by decide
theorem boundary_267 : plan ⟨true, 267, 250, false, false, 9900⟩ = .full := by decide
theorem boundary_drift : plan ⟨true, 268, 251, false, false, 9900⟩ = .full := by decide

def bits : List Bool := [false, true]

/-- One when tier 2 may omit checks. -/
def vectors : List Nat :=
  bits.flatMap fun certified =>
  [0, 267, 268, 400].flatMap fun support =>
  [100, 250, 251].flatMap fun psi =>
  bits.flatMap fun incident =>
  bits.flatMap fun release =>
  [9900, 10000].map fun confidence =>
    (canOmit ⟨certified, support, psi, incident, release, confidence⟩).toNat

end Entitlement
