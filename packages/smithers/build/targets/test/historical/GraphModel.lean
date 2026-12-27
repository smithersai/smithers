import Std

namespace HistoricalImpact
-- A synchronous finite reachability oracle: each step adds edges from the
-- previous reached set only, unlike production's mutable BFS frontier.
def grow (edges : List (Nat × Nat)) (reached : List Nat) : List Nat :=
 edges.foldl (fun acc e =>
  if reached.contains e.1 then
   if acc.contains e.2 then acc else e.2 :: acc
  else acc) reached

def within (edges : List (Nat × Nat)) (seed : Nat) : Nat → List Nat
 | 0 => [seed]
 | fuel + 1 => grow edges (within edges seed fuel)

def firstDistance (edges : List (Nat × Nat)) (seed goal : Nat) : Nat → Option Nat
 | 0 => if seed == goal then some 0 else none
 | fuel + 1 => match firstDistance edges seed goal fuel with
   | some d => some d
   | none => if (within edges seed (fuel + 1)).contains goal then some (fuel + 1) else none

example : firstDistance [(0,1),(1,2),(2,0)] 0 2 3 = some 2 := by decide
example : firstDistance [(0,1)] 0 2 3 = none := by decide
end HistoricalImpact
