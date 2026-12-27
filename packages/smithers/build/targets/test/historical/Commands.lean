namespace Commands

/-- Directories are ordered from root to leaf. The renderer may remove a
    common prefix before choosing how many parent steps to emit. -/
def resolve (cwd : List String) (up : Nat) (rest : List String) : Option (List String) :=
  if up ≤ cwd.length then some (cwd.take (cwd.length - up) ++ rest) else none

theorem rooted (shared branch rest : List String) :
    resolve (shared ++ branch) branch.length rest = some (shared ++ rest) := by
  simp [resolve]

theorem local_path (cwd rest : List String) :
    resolve cwd 0 rest = some (cwd ++ rest) := by
  simp [resolve]

inductive Interpreter where
  | sh | bash | runtime
  deriving DecidableEq

def choose (name : String) : Interpreter :=
  match name.toList.reverse with
  | 'h' :: 's' :: 'a' :: 'b' :: '.' :: _ => .bash
  | 'h' :: 's' :: '.' :: _ => .sh
  | _ => .runtime

theorem bash_suffix (base : String) : choose (base ++ ".bash") = .bash := by
  unfold choose
  rw [String.toList_append, List.reverse_append]
  rfl

theorem sh_suffix (base : String) : choose (base ++ ".sh") = .sh := by
  unfold choose
  rw [String.toList_append, List.reverse_append]
  rfl

#print axioms rooted
#print axioms local_path
#print axioms bash_suffix
#print axioms sh_suffix
end Commands
