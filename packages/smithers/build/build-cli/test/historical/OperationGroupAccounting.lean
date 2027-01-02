import OperationGroup

/- The joinable population excludes subscribers awaiting delivery from an already
   settled promise. Model it as a counter, independently of entry lifetime flags. -/
namespace OperationGroup

structure Counts where
  live : Nat
  starts : Nat
  joins : Nat

def counts (s : State) : Counts :=
  ⟨if s.hasEntry then s.waiters else 0, s.totalStarted, s.totalCoalesced⟩

def account (c : Counts) : Action → Counts
  | .join false false =>
    if c.live = 0 then { c with live := 1, starts := c.starts + 1 }
    else { c with live := c.live + 1, joins := c.joins + 1 }
  | .waiterDetach => { c with live := c.live - 1 }
  | .promiseSettle => { c with live := 0 }
  | _ => c

theorem counts_step (s : State) (hw : WellFormed s) (a : Action) :
    counts (step s a) = account (counts s) a := by
  cases a with
  | join pa pb =>
    cases pa <;> cases pb <;> cases he : s.hasEntry <;>
      simp [counts, account, step, stepJoin, he]
    have hp := (hw.1 he).2.2
    simp [show s.waiters ≠ 0 by omega]
  | waiterDetach =>
    dsimp only [step, stepWaiterDetach]
    split
    · rename_i h
      simp [counts, account, beq_iff_eq.mp h]
    · split
      · rename_i h
        simp only [Bool.and_eq_true, beq_iff_eq] at h
        simp [counts, account, h.1.1, h.1.2]
      · cases he : s.hasEntry <;> simp [counts, account, he]
  | promiseSettle =>
    cases he : s.hasEntry <;> cases ha : s.aborted <;>
      simp [counts, account, step, stepPromiseSettle, he, ha]
  | waiterResolve =>
    cases he : s.hasEntry
    · dsimp only [step, stepWaiterResolve]
      split <;> simp [counts, account, he]
    · simp [step, stepWaiterResolve, (hw.1 he).1, account, counts]
  | drainDetached => rfl

theorem counts_run (s : State) (hw : WellFormed s) (actions : List Action) :
    counts (run s actions) = actions.foldl account (counts s) := by
  induction actions generalizing s with
  | nil => rfl
  | cons a rest ih =>
    simp only [run, List.foldl_cons] at *
    rw [ih _ (step_preserves_wellFormed s hw a), counts_step s hw a]

def accepted : Action → Bool
  | .join false false => true
  | _ => false

theorem account_total (c : Counts) (actions : List Action) :
    (actions.foldl account c).starts + (actions.foldl account c).joins =
      c.starts + c.joins + actions.countP accepted := by
  induction actions generalizing c with
  | nil => simp
  | cons a rest ih =>
    rw [List.foldl_cons, ih, List.countP_cons]
    cases a with
    | join pa pb =>
      cases pa <;> cases pb <;> simp [account, accepted]
      split <;> simp <;> omega
    | _ => simp [account, accepted]

theorem accepted_exactly_once (actions : List Action) :
    (run initial actions).totalStarted + (run initial actions).totalCoalesced =
      actions.countP accepted := by
  have h := account_total (counts initial) actions
  rw [← counts_run initial initial_wellFormed] at h
  simpa [counts, initial] using h

/- Count the current entry as well as pending orphans so the bound remains
   strong enough when the last waiter detaches and the key is reused. -/
def withinStarts (s : State) : Prop :=
  s.detachedCount + (if s.hasEntry then 1 else 0) ≤ s.totalStarted

theorem withinStarts_step (s : State) (h : withinStarts s) (a : Action) :
    withinStarts (step s a) := by
  cases a with
  | join pa pb =>
    cases pa <;> cases pb <;> cases he : s.hasEntry <;>
      simp [withinStarts, step, stepJoin, he] at h ⊢ <;> omega
  | waiterDetach =>
    dsimp only [step, stepWaiterDetach]
    split
    · exact h
    · split
      · rename_i hLast
        have he := (Bool.and_eq_true_iff.mp (Bool.and_eq_true_iff.mp hLast).1).2
        simpa [withinStarts, he] using h
      · exact h
  | promiseSettle =>
    cases he : s.hasEntry <;> cases ha : s.aborted <;>
      simp [withinStarts, step, stepPromiseSettle, he, ha] at h ⊢ <;> omega
  | waiterResolve =>
    dsimp only [step, stepWaiterResolve]
    split <;> exact h
  | drainDetached =>
    cases he : s.hasEntry <;> simp [withinStarts, step, he] at h ⊢ <;> omega

theorem detached_and_active_bounded (actions : List Action) :
    withinStarts (run initial actions) := by
  suffices ∀ s, withinStarts s → withinStarts (run s actions) from
    this initial (by simp [withinStarts, initial])
  induction actions with
  | nil => exact fun _ h => h
  | cons a rest ih => exact fun s h => ih _ (withinStarts_step s h a)

end OperationGroup

#print axioms OperationGroup.counts_run
#print axioms OperationGroup.accepted_exactly_once
#print axioms OperationGroup.detached_and_active_bounded

open OperationGroup

/- The bridge keeps detached work pending until the end of a trace. Both
   fulfillment and rejection close the entry. A digit selects a live waiter. -/
def main : IO Unit := do
  let input ← IO.getStdin
  let output ← IO.getStdout
  repeat
    let line ← input.getLine
    if line.isEmpty then break
    let mut s := initial
    let mut rows := #[]
    for ch in line.trimAscii.toString.toList do
      let action ← match ch with
        | '+' => pure (Action.join false false)
        | 'S' | 'F' => pure Action.promiseSettle
        | d => if d.isDigit then pure Action.waiterDetach else throw (IO.userError "invalid action")
      s := step s action
      let c := counts s
      rows := rows.push [c.live, c.starts, c.joins, s.detachedCount]
    output.putStrLn (toString rows.toList)
