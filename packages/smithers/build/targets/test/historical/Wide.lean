namespace Wide

-- One final read distinguishes an exactly full buffer from another batch.
def reads (entries : Nat) := entries + 1

def yields (entries : Nat) := entries / 256

theorem covers_reads (entries : Nat) :
    yields entries * 256 < reads entries ∧ reads entries ≤ (yields entries + 1) * 256 := by
  unfold reads yields
  omega

theorem next_buffer (entries : Nat) : yields (entries + 256) = yields entries + 1 := by
  unfold yields
  omega

-- Index zero is an undeclared file. Members of the manifest use 1..count.
def affected (count change : Nat) : List Nat :=
  (List.range count).map Nat.succ |>.filter (· == change)

theorem changed_exactly (count change i : Nat) :
    i ∈ affected count change ↔ 0 < i ∧ i ≤ count ∧ i = change := by
  simp only [affected, List.mem_filter, List.mem_map, List.mem_range, beq_iff_eq]
  constructor
  · rintro ⟨⟨x, hx, rfl⟩, eq⟩
    omega
  · rintro ⟨positive, bound, eq⟩
    exact ⟨⟨i - 1, by omega, by omega⟩, eq⟩

#print axioms covers_reads
#print axioms next_buffer
#print axioms changed_exactly
end Wide
