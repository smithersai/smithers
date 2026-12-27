import Std

/- A skip or omission means the run is incomplete even if outcomes disagree. -/
namespace Replay

structure Row where
  baselineFailed : Bool
  normalFailed : Bool
  baselineSkipped : Bool
  normalSkipped : Bool
  mismatch : Bool
  omission : Bool

def partialRow (r : Row) := r.baselineSkipped || r.normalSkipped || r.omission
def disputed (r : Row) := r.mismatch || r.baselineFailed != r.normalFailed
def passed (rows : List Row) := rows.countP (fun r =>
  !partialRow r && !disputed r && !r.normalFailed)
def failures (rows : List Row) := rows.countP (fun r =>
  r.baselineFailed && r.normalFailed && !r.mismatch)
def disputes (rows : List Row) := rows.countP disputed
def incomplete (rows : List Row) (stopped omitted truncated : Bool) :=
  stopped || omitted || truncated || rows.any partialRow

theorem skipped_incomplete (row : Row) (tail : List Row) (s o p : Bool)
    (h : row.baselineSkipped || row.normalSkipped) :
    incomplete (row :: tail) s o p = true := by
  simp only [incomplete, List.any_cons, partialRow]
  grind

theorem failure_persistence (a b : List Row) :
    failures a ≤ failures (a ++ b) := by
  simp [failures, List.countP_append]

theorem dispute_persistence (a b : List Row) :
    disputes a ≤ disputes (a ++ b) := by
  simp [disputes, List.countP_append]

theorem omission_persistence (a b : List Row) (s o p : Bool)
    (h : incomplete a s o p = true) : incomplete (a ++ b) s o p = true := by
  simp_all [incomplete, List.any_append]
  grind

theorem prefix_incomplete (rows : List Row) (s o : Bool) :
    incomplete rows s o true = true := by
  simp [incomplete]

end Replay

#print axioms Replay.skipped_incomplete
#print axioms Replay.failure_persistence
#print axioms Replay.dispute_persistence
#print axioms Replay.omission_persistence
#print axioms Replay.prefix_incomplete

open Replay

def decode (n : Nat) : Row :=
  ⟨n.testBit 0, n.testBit 1, n.testBit 2, n.testBit 3, n.testBit 4, n.testBit 5⟩

def main : IO Unit := do
  for a in List.range 64 do
    for b in List.range 64 do
      for stopped in [false, true] do
        for omitted in [false, true] do
          let rows := [decode a, decode b, decode 0]
          IO.println s!"{a} {b} {stopped} {omitted} {passed rows} {failures rows} {disputes rows} {incomplete rows stopped omitted false}"
