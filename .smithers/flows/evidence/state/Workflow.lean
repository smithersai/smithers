import Std

/- Inputs below are the validated page of a successful dispatch, an open
   first attempt with two required jobs including a running peer, or a cancelled job
   with a single successful step. All clocks are seconds from creation. -/
namespace Workflow

inductive Job where
  | pass | skip | fail | cancel
  deriving DecidableEq

def clean (jobs : List Job) : Bool :=
  jobs.any (· == .pass) && jobs.all (fun j => j == .pass || j == .skip)

theorem clean_iff (jobs : List Job) :
    clean jobs = true ↔ Job.pass ∈ jobs ∧ ∀ j ∈ jobs, j = .pass ∨ j = .skip := by
  simp [clean]

theorem advisory (jobs : List Job) (h : Job.fail ∈ jobs) : clean jobs = false := by
  apply Bool.eq_false_iff.mpr
  intro bad
  have ok := (clean_iff jobs).mp bad
  have := ok.2 .fail h
  simp at this

def certify (jobs : List Job) (total attempt : Nat) (attempts : List Nat) :=
  decide (jobs.length = total) && attempts.all (· == attempt) && clean jobs

theorem certificate (jobs : List Job) (total attempt : Nat) (attempts : List Nat)
    (h : certify jobs total attempt attempts = true) :
    jobs.length = total ∧ (∀ a ∈ attempts, a = attempt) ∧ Job.pass ∈ jobs ∧ Job.fail ∉ jobs := by
  simp [certify] at h
  obtain ⟨⟨size, matching⟩, ok⟩ := h
  exact ⟨size, matching, ((clean_iff jobs).mp ok).1,
    fun fail => Bool.noConfusion (ok.symm.trans (advisory jobs fail))⟩

def blocked (age limit : Nat) (failed : Bool) : Bool := decide (limit ≤ age) || failed

theorem pending_iff (age limit : Nat) (failed : Bool) :
    blocked age limit failed = false ↔ age < limit ∧ failed = false := by
  simp [blocked]

def started (first last observed : Nat) : Bool :=
  decide (first ≤ observed) && decide (observed ≤ last)

theorem witnessed (first last observed : Nat) :
    started first last observed = true ↔ first ≤ observed ∧ observed ≤ last := by
  simp [started]

theorem outsideInterval (first last observed : Nat)
    (h : observed < first ∨ last < observed ∨ last < first) :
    started first last observed = false := by
  simp [started]
  omega

def unassigned (cancelled noSteps zeroRunner emptyName : Bool) :=
  cancelled && noSteps && zeroRunner && emptyName

theorem no_execution_claim (c s r n : Bool) :
    unassigned c s r n = true ↔ c ∧ s ∧ r ∧ n := by
  simp [unassigned, and_assoc]

end Workflow

#print axioms Workflow.clean_iff
#print axioms Workflow.advisory
#print axioms Workflow.certificate
#print axioms Workflow.outsideInterval
#print axioms Workflow.pending_iff
#print axioms Workflow.witnessed
#print axioms Workflow.no_execution_claim

open Workflow

def main : IO Unit := do
  let jobs : List Job := [.pass, .skip, .fail, .cancel]
  for a in jobs.zipIdx do
    for b in jobs.zipIdx do
      IO.println s!"release {a.2} {b.2} {clean [a.1, b.1]}"
  for total in [50, 51] do
    for other in [1, 2] do
      let attempts := other :: List.replicate 49 2
      IO.println s!"page {total} {other} {certify (List.replicate 50 .pass) total 2 attempts}"
  for age in [599, 600, 601, 602] do
    for failed in [true, false] do
      IO.println s!"budget {age} {failed} {blocked age 601 failed}"
  for first in [0, 59, 60, 100, 500] do
    for step in [0, 58, 59, 60, 99, 100, 101, 499, 500, 501] do
      IO.println s!"ran {first} {step} {started first 500 step}"
  for c in [true, false] do
    for s in [true, false] do
      for r in [true, false] do
        for n in [true, false] do
          IO.println s!"idle {c} {s} {r} {n} {unassigned c s r n}"
