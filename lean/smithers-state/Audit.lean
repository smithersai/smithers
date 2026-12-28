import Lean
import SmithersState

/-! Fails unless every theorem of the library rests on Lean's three standard axioms.
`sorry` and `native_decide` each add one of their own, so both fail here too.
`check.mjs` runs this file. -/

open Lean Elab Command

run_cmd do
  let env ← getEnv
  let standard := [``propext, ``Classical.choice, ``Quot.sound]
  let mut audited := 0
  for (name, info) in env.constants.map₁.toList do
    let some idx := env.getModuleIdxFor? name | continue
    unless (env.header.moduleNames[idx.toNat]!).getRoot == `SmithersState do continue
    if (info.isUnsafe || info.isPartial) && !name.isInternal then throwError "{name} is unsafe or partial"
    if let .axiomInfo _ := info then throwError "{name} is an axiom"
    unless info matches .thmInfo _ do continue
    let used ← liftCoreM (collectAxioms name)
    for ax in used do
      unless standard.contains ax do throwError "{name} depends on {ax}"
    audited := audited + 1
  if audited == 0 then throwError "no theorem was audited"
  logInfo m!"{audited} theorems rest on the standard axioms"
