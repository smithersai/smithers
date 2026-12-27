import Std

/- Adapter contract only: the flags represent independently validated HTTP and
   manifest fields. The JavaScript gate executes every emitted combination
   against npmCommand and the Cloud health reader. This is not a proof of fetch,
   JSON parsing, JavaScript semantics, or registry availability. -/
namespace Identity

def manifest (http complete name version command alias : Bool) : Bool :=
  http && complete && name && version && command && alias

theorem manifest_iff (a b c d e f : Bool) :
    manifest a b c d e f = true ↔
    a = true ∧ b = true ∧ c = true ∧ d = true ∧ e = true ∧ f = true := by
  simp [manifest, and_assoc]

theorem missing_alias (a b c d e : Bool) : manifest a b c d e false = false := by
  simp [manifest]

def cloud (http ok hub cache : Bool) : Bool := http && ok && !hub && !cache

theorem cloud_iff (a b c d : Bool) :
    cloud a b c d = true ↔ a = true ∧ b = true ∧ c = false ∧ d = false := by
  simp [cloud, and_assoc]

theorem wrong_route (a b c d : Bool) (h : c = true ∨ d = true) :
    cloud a b c d = false := by
  rcases h with h | h <;> simp [cloud, h]

end Identity

open Identity

def main : IO Unit := do
  for a in [false, true] do
    for b in [false, true] do
      for c in [false, true] do
        for d in [false, true] do
          IO.println s!"cloud {a} {b} {c} {d} {cloud a b c d}"
          for e in [false, true] do
            for f in [false, true] do
              IO.println s!"manifest {a} {b} {c} {d} {e} {f} {manifest a b c d e f}"

#print axioms Identity.manifest_iff
#print axioms Identity.missing_alias
#print axioms Identity.cloud_iff
#print axioms Identity.wrong_route
