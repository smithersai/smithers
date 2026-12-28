import MergeQueue.Invariant

/-!
# Order and priority

A `start` tests a prefix of the ready list, ordered by priority and then
arrival. A `probe` can test any ready change alone and may land first.
-/

namespace MergeQueue

theorem Change.before_trans (a b c : Change) (ab : a.before b = true) (bc : b.before c = true) :
    a.before c = true := by
  simp only [Change.before, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq] at *
  omega

theorem Change.before_total (a b : Change) : (a.before b || b.before a) = true := by
  simp only [Change.before, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq, beq_iff_eq]
  omega

/-- **The ready list puts higher priority first** and breaks ties by arrival. -/
theorem State.ready_sorted (s : State) : s.ready.Pairwise fun a b => a.before b = true :=
  List.pairwise_mergeSort (le := Change.before) Change.before_trans Change.before_total _

/-- The ready list is exactly the queued changes: none missing, none added. -/
theorem State.ready_exact (s : State) (c : Change) : c ∈ s.ready ↔ c ∈ s.changes ∧ c.status = .queued :=
  State.mem_ready

/-- **A start tests the first ready changes.** A successful `start` adds one
run on the target's tree plus the first `count` ready changes. -/
theorem start_takes_the_first {cfg : Config} {s : State} {count : Nat} (started : s.start cfg count ≠ s) :
    (s.start cfg count).runs =
        s.runs ++ [{ id := s.nextRun, base := s.main, batch := (s.ready.take count).map Change.part, results := [] }]
      ∧ 0 < count ∧ count ≤ s.ready.length := by
  unfold State.start at started ⊢
  simp only at started ⊢
  split
  · rename_i refused
    simp only [refused, if_true] at started
    exact absurd rfl started
  · rename_i guard
    simp only [not_or, Nat.not_lt] at guard
    exact ⟨rfl, Nat.pos_of_ne_zero guard.1, guard.2.1⟩

/-- Every change in a ready prefix precedes every change in the remaining
suffix according to `Change.before`. -/
theorem nothing_overtaken (s : State) (count : Nat) :
    ∀ taken ∈ s.ready.take count, ∀ left ∈ s.ready.drop count, taken.before left = true := by
  have sorted := s.ready_sorted
  rw [← List.take_append_drop count s.ready, List.pairwise_append] at sorted
  exact sorted.2.2

/-- Among changes of one priority, the earlier arrival comes first in the
ready list. A fix gets a new arrival number. -/
theorem earlier_arrival_first {a b : Change} (same : a.priority = b.priority) (first : a.seq ≤ b.seq) :
    a.before b = true := by
  simp [Change.before, same, first]

/-- **Higher priority comes first in the ready list**, regardless of arrival. -/
theorem higher_priority_first {a b : Change} (higher : b.priority < a.priority) :
    a.before b = true ∧ b.before a = false := by
  constructor
  · simp [Change.before, higher]
  · simp only [Change.before, Bool.or_eq_false_iff, decide_eq_false_iff_not, Bool.and_eq_false_iff,
      beq_eq_false_iff_ne, ne_eq]
    omega

/-- **A fix gets a fresh arrival number.** The next revision keeps its
priority and takes an arrival number above every previous one. Every other
change stays as it was. -/
theorem fix_requeues_at_the_back {cfg : Config} {s : State} (inv : Inv cfg s) {c : Change} (member : c ∈ s.changes)
    (fixing : c.status.isFixing = true) :
    { c with rev := c.rev + 1, seq := s.nextSeq, status := Status.queued } ∈ (s.fixed c.id c.attempts).changes
      ∧ (∀ d ∈ s.changes, d.seq < s.nextSeq)
      ∧ ∀ d ∈ s.changes, d.id ≠ c.id → d ∈ (s.fixed c.id c.attempts).changes := by
  rw [State.fixed_of_fixing s member fixing]
  refine ⟨?_, inv.seqs, ?_⟩
  · simp only [State.fixedNow, List.mem_map]
    exact ⟨c, member, by simp [fixing]⟩
  · intro d dMember other
    simp only [State.fixedNow, List.mem_map]
    exact ⟨d, dMember, by simp [other]⟩

/-- A fix joins the ready list behind changes of the same priority. -/
theorem fix_joins_behind_peers {cfg : Config} {s : State} (inv : Inv cfg s)
    {c d : Change} (hc : c ∈ s.changes) (hf : c.status.isFixing = true)
    (hd : d ∈ s.ready) (hp : d.priority = c.priority) :
    let fresh : Change := { c with rev := c.rev + 1, seq := s.nextSeq, status := .queued }
    fresh ∈ (s.fixed c.id c.attempts).ready ∧ fresh.before d = false := by
  dsimp only
  have fixed := fix_requeues_at_the_back inv hc hf
  have hseq := fixed.2.1 d ((s.ready_exact d).mp hd).1
  have later : ¬ s.nextSeq ≤ d.seq := by omega
  constructor
  · exact ((s.fixed c.id c.attempts).ready_exact _).mpr ⟨fixed.1, rfl⟩
  · simp [Change.before, hp, later]

end MergeQueue
