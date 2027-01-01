/-!
Safe-head promotion on one line (`chain/Heads.ts`, `chain/Proof.ts`).

The unsafe head advances on every derived commit. The safe head moves only by a
compare-and-set that needs a proof at the line's current epoch, covering every
required obligation, with no open trap, a non-empty required set and every other
condition of `complete(p, current)`. A fence (a reconciliation or a same-oid
repair) starts a new epoch.

Spine positions count from one; position zero means no safe head yet. Revocation,
which may move the safe head back to an earlier untainted anchor, is a separate
reducer step and is outside this model.
-/
namespace Chain

structure Proof where
  epochMatch : Bool
  allRequiredPresent : Bool
  noOpenTrap : Bool
  nonEmptyRequired : Bool
  completeProof : Bool
  deriving DecidableEq

structure Head where
  epoch : Nat
  tip : Nat
  safe : Nat
  deriving DecidableEq

def admissible (p : Proof) : Bool :=
  p.epochMatch && p.allRequiredPresent && p.noOpenTrap && p.nonEmptyRequired && p.completeProof

/-- Compare-and-set: the proof names a strictly later spine position. -/
def promote (h : Head) (p : Proof) (target : Nat) : Head :=
  if admissible p && decide (h.safe < target) then { h with safe := target } else h

def derive (h : Head) : Head := { h with tip := h.tip + 1 }

def fence (h : Head) : Head := { h with epoch := h.epoch + 1 }

inductive Step where
  | derive
  | fence
  | promote (p : Proof) (target : Nat)

def step (h : Head) : Step → Head
  | .derive => derive h
  | .fence => fence h
  | .promote p target => promote h p target

def run (h : Head) (steps : List Step) : Head := steps.foldl step h

variable (h : Head) (p : Proof) (target : Nat)

theorem wrong_epoch_never_promotes (e : p.epochMatch = false) : promote h p target = h := by
  simp [promote, admissible, e]

theorem missing_label_never_promotes (e : p.allRequiredPresent = false) : promote h p target = h := by
  simp [promote, admissible, e]

theorem open_trap_never_promotes (e : p.noOpenTrap = false) : promote h p target = h := by
  simp [promote, admissible, e]

theorem empty_required_never_promotes (e : p.nonEmptyRequired = false) : promote h p target = h := by
  simp [promote, admissible, e]

theorem incomplete_never_promotes (e : p.completeProof = false) : promote h p target = h := by
  simp [promote, admissible, e]

theorem backward_never_promotes (e : target ≤ h.safe) : promote h p target = h := by
  simp [promote, Nat.not_lt.mpr e]

theorem moved_requires_admissible (moved : (promote h p target).safe ≠ h.safe) :
    admissible p = true ∧ h.safe < target := by
  by_cases a : admissible p = true <;> by_cases l : h.safe < target <;> simp_all [promote]

theorem promote_reaches_target (a : admissible p = true) (l : h.safe < target) :
    (promote h p target).safe = target := by
  simp [promote, a, l]

theorem promote_keeps_epoch : (promote h p target).epoch = h.epoch := by
  unfold promote; split <;> rfl

theorem promote_keeps_tip : (promote h p target).tip = h.tip := by
  unfold promote; split <;> rfl

theorem safe_monotone_step (s : Step) : h.safe ≤ (step h s).safe := by
  cases s with
  | derive => exact Nat.le_refl _
  | fence => exact Nat.le_refl _
  | promote p target =>
    simp only [step, promote]
    split
    · next c => simp only [Bool.and_eq_true, decide_eq_true_eq] at c; exact Nat.le_of_lt c.2
    · exact Nat.le_refl _

theorem epoch_monotone_step (s : Step) : h.epoch ≤ (step h s).epoch := by
  cases s with
  | derive => exact Nat.le_refl _
  | fence => exact Nat.le_succ _
  | promote p target => simp only [step]; rw [promote_keeps_epoch]; exact Nat.le_refl _

theorem fence_advances_epoch : h.epoch < (fence h).epoch := Nat.lt_succ_self _

theorem safe_monotone (steps : List Step) : h.safe ≤ (run h steps).safe := by
  induction steps generalizing h with
  | nil => exact Nat.le_refl _
  | cons s rest ih => exact Nat.le_trans (safe_monotone_step h s) (ih (step h s))

theorem epoch_monotone (steps : List Step) : h.epoch ≤ (run h steps).epoch := by
  induction steps generalizing h with
  | nil => exact Nat.le_refl _
  | cons s rest ih => exact Nat.le_trans (epoch_monotone_step h s) (ih (step h s))

theorem stale_proof_after_fence (stale : p.epochMatch = false) :
    promote (fence h) p target = fence h := by
  simp [promote, admissible, stale]

theorem green_promotes : promote ⟨0, 2, 0⟩ ⟨true, true, true, true, true⟩ 2 = ⟨0, 2, 2⟩ := by decide
theorem trap_holds : promote ⟨0, 2, 1⟩ ⟨true, true, false, true, true⟩ 2 = ⟨0, 2, 1⟩ := by decide

def bits : List Bool := [false, true]

/-- For each proof and a target behind, at or after safe position 2: the new safe position. -/
def vectors : List Nat :=
  bits.flatMap fun epoch =>
  bits.flatMap fun labels =>
  bits.flatMap fun trap =>
  bits.flatMap fun nonEmpty =>
  bits.flatMap fun whole =>
  [1, 2, 3].map fun target =>
    (promote ⟨0, 3, 2⟩ ⟨epoch, labels, trap, nonEmpty, whole⟩ target).safe

end Chain
