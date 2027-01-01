import HostedFencing

/-!
Replay properties of the existing cloud_sessions model. Check from apps/sh with
the Lean version pinned in spec/lean/cloud_sessions:

    out=$(mktemp -d)
    lean --root=spec/lean/cloud_sessions -o "$out/HostedFencing.olean" spec/lean/cloud_sessions/HostedFencing.lean
    LEAN_PATH="$out" lean -DwarningAsError=true spec/lean/HostedStopReplay.lean

A live retry can refresh the checkpoint. Only the identity and the distinction
between a checkpointed stop and verified absence are permanent.
-/
namespace HostedFencing

def Recorded (s : State) (sb op : Nat) (kind : ReceiptKind) : Prop :=
  s.stopSandbox = some sb ∧ s.stopOp = some op ∧ s.receipt = kind ∧ kind ≠ .none

theorem bound_identity {s t : State} {sb op : Nat} (h : bindIdentity s sb op = some t) :
    t.stopSandbox = some sb ∧ t.stopOp = some op := by
  unfold bindIdentity at h
  cases hs : s.stopSandbox <;> cases ho : s.stopOp <;> simp [hs, ho] at h
  all_goals try subst t; exact ⟨rfl, rfl⟩
  obtain ⟨⟨rfl, rfl⟩, rfl⟩ := h
  exact ⟨hs, ho⟩

theorem successful_stop_recorded (s : State) (sb op : Nat) (ckpt : CheckpointKind)
    (allowMissing signalStops : Bool) :
    let t := stepStopRuntime s sb op ckpt allowMissing signalStops
    t.lastOutcome = .ok → Recorded t sb op t.receipt := by
  let post := fun t : State => t.lastOutcome = .ok → Recorded t sb op t.receipt
  change post (stepStopRuntime s sb op ckpt allowMissing signalStops)
  unfold stepStopRuntime
  cases hb : bindIdentity s sb op with
  | none => simp [post]
  | some t =>
    obtain ⟨hs, ho⟩ := bound_identity hb
    obtain ⟨_, _, _, _, _, _, _, hcs, hco⟩ := applyCheckpoint_preserves t ckpt
    dsimp only
    repeat' split
    all_goals simp [post, Recorded, hs, ho, hcs, hco]

theorem stop_preserves_recorded {s : State} {sb op : Nat} {kind : ReceiptKind}
    (h : Recorded s sb op kind) (target request : Nat) (ckpt : CheckpointKind)
    (allowMissing signalStops : Bool) :
    Recorded (stepStopRuntime s target request ckpt allowMissing signalStops) sb op kind := by
  obtain ⟨hs, ho, hr, hk⟩ := h
  obtain ⟨_, _, _, hc, _, _, _, hcs, hco⟩ := applyCheckpoint_preserves s ckpt
  by_cases same : (sb == target && op == request) = true
  · simp only [stepStopRuntime, bindIdentity, hs, ho, same, ↓reduceIte]
    cases kind with
    | none => contradiction
    | computeAbsent =>
      simp [hr]
      repeat' first | exact ⟨rfl, rfl, rfl, hk⟩ | split
    | stopped =>
      simp [hr]
      repeat' first
        | exact ⟨rfl, rfl, rfl, hk⟩
        | exact ⟨hcs.trans hs, hco.trans ho, hc.trans hr, hk⟩
        | exact ⟨hcs.trans hs, hco.trans ho, rfl, hk⟩
        | split
  · simp only [stepStopRuntime, bindIdentity, hs, ho, same, Bool.false_eq_true, ↓reduceIte]
    exact ⟨rfl, rfl, hr, hk⟩

theorem step_preserves_recorded {s : State} {sb op : Nat} {kind : ReceiptKind}
    (h : Recorded s sb op kind) (a : Action) :
    Recorded (step s a) sb op kind := by
  cases a with
  | stopRuntime target request ckpt am ss => exact stop_preserves_recorded h target request ckpt am ss
  | _ =>
    simp only [step, stepWakeStart, stepSettleLive, stepHubRequestStop, stepHubFinalizeStop]
    all_goals repeat' first | exact h | split

theorem recorded_forever {s : State} {sb op : Nat} {kind : ReceiptKind}
    (h : Recorded s sb op kind) (actions : List Action) :
    Recorded (run s actions) sb op kind := by
  induction actions generalizing s with
  | nil => exact h
  | cons a rest ih => exact ih (step_preserves_recorded h a)

/-- Both outcomes are attainable after a successful wake, for any identity. -/
theorem both_receipts_reachable (sb op : Nat) :
    let live := step initial (.wakeStart true)
    let saved := step live (.stopRuntime sb op (.snapshot 1) false true)
    let lost := step (step live .dropComputeUnexpectedly) (.stopRuntime sb op .none true false)
    saved.lastOutcome = .ok ∧ Recorded saved sb op .stopped ∧
    lost.lastOutcome = .ok ∧ Recorded lost sb op .computeAbsent := by
  exact ⟨rfl, ⟨rfl, rfl, rfl, by decide⟩, rfl, ⟨rfl, rfl, rfl, by decide⟩⟩

/-- Once absence is certified, a matching retry succeeds without changing
the checkpoint. A prior absence receipt itself permits the missing checkpoint. -/
theorem absent_replay {s : State} {sb op : Nat} {kind : ReceiptKind}
    (hw : WellFormed s) (h : Recorded s sb op kind)
    (gone : s.computeLive = false) (cert : absentCertified s = true)
    (ckpt : CheckpointKind) (allowMissing signalStops : Bool)
    (permit : kind = .computeAbsent → allowMissing = true) :
    stepStopRuntime s sb op ckpt allowMissing signalStops = { s with lastOutcome := .ok } := by
  obtain ⟨hs, ho, hr, hk⟩ := h
  cases kind with
  | none => contradiction
  | computeAbsent =>
    have missing := hw.2.2.2.1 hr
    simp [stepStopRuntime, bindIdentity, hs, ho, hr, gone, cert, missing, permit rfl]
  | stopped =>
    have saved := hw.2.2.2.2.1 hr
    simp [stepStopRuntime, bindIdentity, hs, ho, hr, gone, cert, saved, applyCheckpoint]

/-- Conflicting retries change only the diagnostic, even if compute is live again. -/
theorem foreign_retry_after_receipt {s : State} {sb op : Nat} {kind : ReceiptKind}
    (h : Recorded s sb op kind) (actions : List Action) (target request : Nat)
    (foreign : target ≠ sb ∨ request ≠ op) (ckpt : CheckpointKind)
    (allowMissing signalStops : Bool) :
    stepStopRuntime (run s actions) target request ckpt allowMissing signalStops =
      { run s actions with lastOutcome := .conflict } := by
  obtain ⟨hs, ho, _, _⟩ := recorded_forever h actions
  rcases foreign with hsb | hop
  · simp [stepStopRuntime, bindIdentity, hs, ho, Ne.symm hsb]
  · simp [stepStopRuntime, bindIdentity, hs, ho, Ne.symm hop]

/-- A late live observation cannot turn an absence receipt into a destructive stop. -/
theorem late_live_after_absence {s : State} {sb op : Nat}
    (h : Recorded s sb op .computeAbsent) (actions : List Action)
    (live : (run s actions).computeLive = true) (ckpt : CheckpointKind)
    (allowMissing signalStops : Bool) :
    stepStopRuntime (run s actions) sb op ckpt allowMissing signalStops =
      { run s actions with lastOutcome := .stopNotConfirmed } := by
  obtain ⟨hs, ho, hr, _⟩ := recorded_forever h actions
  simp [stepStopRuntime, bindIdentity, hs, ho, hr, live]

end HostedFencing
