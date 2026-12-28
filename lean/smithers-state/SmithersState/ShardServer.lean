/-!
# The shard sequencer production runs, and the client that follows it

A model of the one writer of a shard's total order.

Source read (`main` at 7eca534f72):

* `packages/smithers/flows/sync/src/ShardServer.ts`: `make` (`sequence`,
  `page`, `compact`, `advanceEpoch`).
* `packages/smithers/flows/sync/src/ShardClient.ts`: `pull`.

`DoSqliteShard` runs the same `ShardServer.make` inside a Durable Object, with
the chat reducer as `decide`. `packages/smithers/flows/sync/test/ShardServer.lean-diff.test.ts`
runs seeded traces through this model and the TypeScript and compares every
reply and every state.

The sequencer differs from the reference envelope in `Sync.lean` in three ways:

* A refused command keeps a receipt. Its key is answered `refused` for good, even
  when the command would be accepted later.
* An accepted command takes exactly one sequence number, whatever number of
  events it carries, zero included.
* A client takes a snapshot of its own epoch, as it must after a compaction.

The model is generic in the reducer, the key and the content. Two commands have
equal content here when TypeScript gives them equal content hashes: hash
collisions are not modelled. `compact` trusts the state its caller supplies, as
the source does, so the convergence theorems assume that state is the fold of
the entries it replaces (`Op.compact` folds them). Storage and transport are not
modelled: `atomic` is assumed to be all or nothing.

Self contained: Lean 4 core only, no proof placeholders or additional axioms.
-/

namespace SmithersState.ShardServer

/-- The reducer's answer to one command. `aborted` is a `decide` that throws: the
transaction rolls back, so nothing is written and no receipt is kept. -/
inductive Verdict (E : Type) where
  | accepted (events : List E)
  | refused (reason : String)
  | aborted
  deriving DecidableEq, Repr

/-- The state a shard serves: how it starts, what it admits and how an event of
the entry at a sequence number changes it. -/
structure Reducer (S C E : Type) where
  init : S
  decide : S → C → Verdict E
  apply : S → Nat → E → S

structure Entry (K E : Type) where
  seq : Nat
  epoch : Nat
  key : K
  events : List E
  deriving DecidableEq, Repr

/-- What a key was answered. A refusal holds no position. -/
inductive Answer where
  | accepted (epoch seq : Nat)
  | refused (reason : String)
  deriving DecidableEq, Repr

structure Receipt (K C : Type) where
  key : K
  content : C
  answer : Answer
  deriving DecidableEq, Repr

structure Shard (K S C E : Type) where
  epoch : Nat
  head : Nat
  /-- The entries through `floor` are gone; `snapshot` is their fold. -/
  floor : Nat
  snapshot : S
  entries : List (Entry K E)
  receipts : List (Receipt K C)

inductive Reply where
  | accepted (epoch seq : Nat)
  | duplicate (epoch seq : Nat)
  | refused (reason : String)
  /-- The key names other content. The position is the first content's, if it has one. -/
  | conflict (position : Option (Nat × Nat))
  | staleEpoch (current : Nat)
  | aborted
  deriving DecidableEq, Repr

variable {K S C E : Type}

def applyEntry (R : Reducer S C E) (s : S) (e : Entry K E) : S :=
  e.events.foldl (fun s ev => R.apply s e.seq ev) s

def replay (R : Reducer S C E) (s : S) (es : List (Entry K E)) : S :=
  es.foldl (applyEntry R) s

def Shard.empty (R : Reducer S C E) : Shard K S C E :=
  { epoch := 0, head := 0, floor := 0, snapshot := R.init, entries := [], receipts := [] }

/-- What `decide` reads: the snapshot and every entry after it. -/
def Shard.state (R : Reducer S C E) (sh : Shard K S C E) : S :=
  replay R sh.snapshot sh.entries

def findReceipt [DecidableEq K] (rs : List (Receipt K C)) (key : K) : Option (Receipt K C) :=
  rs.find? (fun r => decide (r.key = key))

/-- The answer to a retry of the same content. -/
def Answer.again : Answer → Reply
  | .accepted e s => .duplicate e s
  | .refused reason => .refused reason

def Answer.position : Answer → Option (Nat × Nat)
  | .accepted e s => some (e, s)
  | .refused _ => none

/-- `sequence`. Order of checks: epoch, receipt, `decide`. -/
def submit [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh : Shard K S C E) (epoch : Nat) (key : K) (content : C) :
    Shard K S C E × Reply :=
  if epoch = sh.epoch then
    match findReceipt sh.receipts key with
    | some r =>
      if r.content = content then (sh, r.answer.again) else (sh, .conflict r.answer.position)
    | none =>
      match R.decide (sh.state R) content with
      | .aborted => (sh, .aborted)
      | .refused reason =>
        ({ sh with receipts := ⟨key, content, .refused reason⟩ :: sh.receipts }, .refused reason)
      | .accepted events =>
        ({ sh with
            head := sh.head + 1
            entries := sh.entries ++ [⟨sh.head + 1, sh.epoch, key, events⟩]
            receipts := ⟨key, content, .accepted sh.epoch (sh.head + 1)⟩ :: sh.receipts },
          .accepted sh.epoch (sh.head + 1))
  else (sh, .staleEpoch sh.epoch)

/-- `compact`: drops the entries through `seq` and keeps `state` in their place.
A `seq` outside `floor..head` changes nothing. -/
def compact (sh : Shard K S C E) (seq : Nat) (state : S) : Shard K S C E × Bool :=
  if sh.floor ≤ seq ∧ seq ≤ sh.head then
    ({ sh with
        floor := seq
        snapshot := state
        entries := sh.entries.filter (fun e => decide (seq < e.seq)) }, true)
  else (sh, false)

/-- The fold through `seq`: the state an honest caller compacts with. -/
def Shard.stateThrough (R : Reducer S C E) (sh : Shard K S C E) (seq : Nat) : S :=
  replay R sh.snapshot (sh.entries.filter (fun e => decide (e.seq ≤ seq)))

def advanceEpoch (sh : Shard K S C E) : Shard K S C E := { sh with epoch := sh.epoch + 1 }

inductive Pulled (K E : Type) where
  | resync
  | page (entries : List (Entry K E)) (through : Nat) (done : Bool)
  deriving DecidableEq, Repr

/-- `page`: the entries after `after`, or `resync` for another epoch or a cursor
the shard no longer holds the entries for. -/
def pull (sh : Shard K S C E) (epoch after limit : Nat) : Pulled K E :=
  if epoch = sh.epoch ∧ sh.floor ≤ after ∧ after ≤ sh.head then
    .page ((sh.entries.filter (fun e => decide (after < e.seq))).take limit)
      (min (after + limit) sh.head) (min (after + limit) sh.head == sh.head)
  else .resync

structure Client (S : Type) where
  epoch : Nat
  applied : Nat
  state : S
  deriving DecidableEq, Repr

def Client.empty (R : Reducer S C E) : Client S := { epoch := 0, applied := 0, state := R.init }

/-- One turn of `ShardClient.pull`: apply the page, or take the snapshot whatever
its epoch. The flag says the client is caught up. -/
def Client.pull (R : Reducer S C E) (sh : Shard K S C E) (c : Client S) (limit : Nat) :
    Client S × Bool :=
  match ShardServer.pull sh c.epoch c.applied limit with
  | .page entries through done =>
    ({ c with applied := through, state := replay R c.state entries }, done)
  | .resync => ({ epoch := sh.epoch, applied := sh.floor, state := sh.snapshot }, false)

/-! ## A key gets one answer for good -/

/-- What can happen to a shard. `compact` folds the entries it drops. -/
inductive Op (K C : Type) where
  | submit (epoch : Nat) (key : K) (content : C)
  | compact (seq : Nat)
  | advanceEpoch

def step [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh : Shard K S C E) : Op K C → Shard K S C E
  | .submit epoch key content => (submit R sh epoch key content).1
  | .compact seq => (compact sh seq (sh.stateThrough R seq)).1
  | .advanceEpoch => advanceEpoch sh

def run [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh : Shard K S C E) (ops : List (Op K C)) : Shard K S C E :=
  ops.foldl (step R) sh

/-- A submit adds at most one receipt, and only for a key that had none. -/
theorem submit_receipts [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh : Shard K S C E) (epoch : Nat) (key : K)
    (content : C) :
    (submit R sh epoch key content).1.receipts = sh.receipts
      ∨ findReceipt sh.receipts key = none
        ∧ ∃ answer, (submit R sh epoch key content).1.receipts
          = ⟨key, content, answer⟩ :: sh.receipts := by
  unfold submit
  split
  · split
    · split <;> exact Or.inl rfl
    · rename_i hnone
      split
      · exact Or.inl rfl
      · exact Or.inr ⟨hnone, _, rfl⟩
      · exact Or.inr ⟨hnone, _, rfl⟩
  · exact Or.inl rfl

theorem step_keeps_receipt [DecidableEq K] [DecidableEq C] (R : Reducer S C E)
    (sh : Shard K S C E) (op : Op K C) (key : K) (r : Receipt K C) (h : findReceipt sh.receipts key = some r) :
    findReceipt (step R sh op).receipts key = some r := by
  cases op with
  | submit epoch key' content =>
    rcases submit_receipts R sh epoch key' content with e | ⟨hnone, answer, e⟩
    · simpa [step, e] using h
    · have hne : key' ≠ key := by
        intro e'; subst e'; rw [hnone] at h; cases h
      simp only [step, e, findReceipt, List.find?_cons, hne, decide_false]
      exact h
  | compact seq =>
    simp only [step, compact]
    split <;> exact h
  | advanceEpoch => exact h

/-- Receipts are permanent. -/
theorem run_keeps_receipt [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (ops : List (Op K C)) (sh : Shard K S C E)
    (key : K) (r : Receipt K C) (h : findReceipt sh.receipts key = some r) :
    findReceipt (run R sh ops).receipts key = some r := by
  induction ops generalizing sh with
  | nil => exact h
  | cons op ops ih => exact ih (step R sh op) (step_keeps_receipt R sh op key r h)

/-- A key that holds a receipt is answered from it, and the submit changes nothing. -/
theorem known_key_answered_from_receipt [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh : Shard K S C E) (key : K)
    (r : Receipt K C) (h : findReceipt sh.receipts key = some r) :
    submit R sh sh.epoch key r.content = (sh, r.answer.again) := by
  simp [submit, h]

/-- The same key with other content is a conflict, and changes nothing. -/
theorem other_content_conflicts [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh : Shard K S C E) (key : K) (content : C)
    (r : Receipt K C) (h : findReceipt sh.receipts key = some r) (ne : r.content ≠ content) :
    submit R sh sh.epoch key content = (sh, .conflict r.answer.position) := by
  simp [submit, h, ne]

/-- Another epoch is refused before anything is read or written. -/
theorem other_epoch_refused [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh : Shard K S C E) (epoch : Nat) (key : K)
    (content : C) (ne : epoch ≠ sh.epoch) :
    submit R sh epoch key content = (sh, .staleEpoch sh.epoch) := by
  simp [submit, ne]

/-- A `decide` that throws writes nothing, so the same command can be tried again. -/
theorem aborted_changes_nothing [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh : Shard K S C E) (epoch : Nat) (key : K)
    (content : C) (h : (submit R sh epoch key content).2 = .aborted) :
    (submit R sh epoch key content).1 = sh := by
  unfold submit at h ⊢
  split
  · rename_i he
    simp only [he, ite_true] at h
    split
    · split <;> rfl
    · rename_i hnone
      simp only [hnone] at h
      split
      · rfl
      · rename_i heq
        simp [heq] at h
      · rename_i heq
        simp [heq] at h
  · rfl

/-- A new decision is recorded as it was answered. -/
theorem refused_records_receipt [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh sh' : Shard K S C E) (epoch : Nat)
    (key : K) (content : C) (reason : String)
    (h : submit R sh epoch key content = (sh', .refused reason)) :
    findReceipt sh'.receipts key = some ⟨key, content, .refused reason⟩ := by
  unfold submit at h
  split at h
  · split at h
    · rename_i r hr
      split at h
      · rename_i hc
        injection h with h1 h2
        subst h1
        have hkey : r.key = key := by simpa using List.find?_some hr
        cases ha : r.answer with
        | accepted e s => rw [ha] at h2; cases h2
        | refused reason' =>
          rw [ha] at h2
          injection h2 with h2
          subst h2
          rw [hr]
          cases r
          simp_all
      · injection h with _ h2; cases h2
    · split at h
      · injection h with _ h2; cases h2
      · injection h with h1 h2
        injection h2 with h2
        subst h1 h2
        simp [findReceipt]
      · injection h with _ h2; cases h2
  · injection h with _ h2; cases h2

theorem accepted_records_receipt [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh sh' : Shard K S C E) (epoch : Nat)
    (key : K) (content : C) (e s : Nat)
    (h : submit R sh epoch key content = (sh', .accepted e s)) :
    findReceipt sh'.receipts key = some ⟨key, content, .accepted e s⟩ := by
  unfold submit at h
  split at h
  · split at h
    · rename_i r _
      split at h
      · injection h with _ h2
        cases ha : r.answer <;> rw [ha] at h2 <;> cases h2
      · injection h with _ h2; cases h2
    · split at h
      · injection h with _ h2; cases h2
      · injection h with _ h2; cases h2
      · injection h with h1 h2
        injection h2 with he hs
        subst h1 he hs
        simp [findReceipt]
  · injection h with _ h2; cases h2

/-- **A refusal is final.** Once a command is refused, every retry of it under the
current epoch is refused for the same reason and changes nothing, whatever was
submitted, compacted or fenced in between. The person who was told it failed was
told the truth. -/
theorem refused_for_good [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh sh' : Shard K S C E) (epoch : Nat) (key : K)
    (content : C) (reason : String)
    (h : submit R sh epoch key content = (sh', .refused reason)) (later : List (Op K C)) :
    submit R (run R sh' later) (run R sh' later).epoch key content
      = (run R sh' later, .refused reason) :=
  known_key_answered_from_receipt R _ key ⟨key, content, .refused reason⟩
    (run_keeps_receipt R later sh' key _ (refused_records_receipt R sh sh' epoch key content reason h))

/-- **An acceptance is final.** Once a command is accepted, every retry of it under
the current epoch reports the first position and changes nothing. -/
theorem accepted_once [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh sh' : Shard K S C E) (epoch : Nat) (key : K)
    (content : C) (e s : Nat)
    (h : submit R sh epoch key content = (sh', .accepted e s)) (later : List (Op K C)) :
    submit R (run R sh' later) (run R sh' later).epoch key content
      = (run R sh' later, .duplicate e s) :=
  known_key_answered_from_receipt R _ key ⟨key, content, .accepted e s⟩
    (run_keeps_receipt R later sh' key _ (accepted_records_receipt R sh sh' epoch key content e s h))

/-- An accepted command takes the next sequence number and no other, zero events included. -/
theorem accepted_takes_next [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (sh sh' : Shard K S C E) (epoch : Nat) (key : K)
    (content : C) (e s : Nat) (h : submit R sh epoch key content = (sh', .accepted e s)) :
    e = sh.epoch ∧ s = sh.head + 1 ∧ sh'.head = sh.head + 1 := by
  unfold submit at h
  split at h
  · split at h
    · rename_i r _
      split at h
      · injection h with _ h2
        cases ha : r.answer <;> rw [ha] at h2 <;> cases h2
      · injection h with _ h2; cases h2
    · split at h
      · injection h with _ h2; cases h2
      · injection h with _ h2; cases h2
      · injection h with h1 h2
        injection h2 with he hs
        subst h1 he hs
        exact ⟨rfl, rfl, rfl⟩
  · injection h with _ h2; cases h2

/-! ## The order is gapless, and a compaction loses nothing -/

/-- `Numbered k es`: the entries carry `k+1, k+2, …` with no hole. -/
def Numbered : Nat → List (Entry K E) → Prop
  | _, [] => True
  | k, e :: es => e.seq = k + 1 ∧ Numbered (k + 1) es

theorem numbered_append {k : Nat} {xs ys : List (Entry K E)} (hx : Numbered k xs)
    (hy : Numbered (k + xs.length) ys) : Numbered k (xs ++ ys) := by
  induction xs generalizing k with
  | nil => simpa using hy
  | cons x xs ih =>
    refine ⟨hx.1, ih hx.2 ?_⟩
    have e : k + (x :: xs).length = k + 1 + xs.length := by simp; omega
    rw [← e]; exact hy

theorem numbered_drop {k : Nat} (m : Nat) {es : List (Entry K E)} (h : Numbered k es)
    (hm : m ≤ es.length) : Numbered (k + m) (es.drop m) := by
  induction es generalizing k m with
  | nil => simp [Numbered]
  | cons e es ih =>
    cases m with
    | zero => simpa using h
    | succ m =>
      have := ih m h.2 (by simpa using hm)
      have e' : k + (m + 1) = k + 1 + m := by omega
      rw [e']; simpa using this

/-- In a numbered list, the entries after a sequence number are a suffix. -/
theorem filter_after {k m : Nat} {es : List (Entry K E)} (h : Numbered k es) :
    es.filter (fun e => decide (k + m < e.seq)) = es.drop m := by
  induction es generalizing k m with
  | nil => simp
  | cons e es ih =>
    cases m with
    | zero =>
      have rest := ih (k := k + 1) (m := 0) h.2
      have all : es.filter (fun e => decide (k + 0 < e.seq)) = es := by
        apply List.filter_eq_self.mpr
        intro x hx
        have hmem : x ∈ es.filter (fun e => decide (k + 1 + 0 < e.seq)) := by rw [rest]; simpa using hx
        have := (List.mem_filter.mp hmem).2
        simp at this ⊢; omega
      rw [List.filter_cons, all]
      simp [h.1]
    | succ m =>
      have e' : k + (m + 1) = k + 1 + m := by omega
      rw [List.filter_cons, e', ih h.2]
      simp [h.1]

/-- In a numbered list, the entries through a sequence number are a prefix. -/
theorem filter_through {k m : Nat} {es : List (Entry K E)} (h : Numbered k es) :
    es.filter (fun e => decide (e.seq ≤ k + m)) = es.take m := by
  induction es generalizing k m with
  | nil => simp
  | cons e es ih =>
    cases m with
    | zero =>
      have rest := ih (k := k + 1) (m := 0) h.2
      have none : es.filter (fun e => decide (e.seq ≤ k + 0)) = [] := by
        apply List.filter_eq_nil_iff.mpr
        intro x hx
        have hnot : x ∉ es.filter (fun e => decide (e.seq ≤ k + 1 + 0)) := by rw [rest]; simp
        intro hle
        apply hnot
        refine List.mem_filter.mpr ⟨hx, ?_⟩
        simp at hle ⊢; omega
      rw [List.filter_cons, none]
      simp [h.1]
    | succ m =>
      have e' : k + (m + 1) = k + 1 + m := by omega
      rw [List.filter_cons, e', ih h.2]
      have : e.seq ≤ k + 1 + m := by have := h.1; omega
      simp [this]

/-- `Inv R sh history`: `history` is every entry the shard ever sequenced. The shard
holds the part after its floor and the fold of the part before. -/
structure Inv [DecidableEq K] (R : Reducer S C E) (sh : Shard K S C E) (history : List (Entry K E)) : Prop where
  numbered : Numbered 0 history
  head : history.length = sh.head
  floor : sh.floor ≤ sh.head
  entries : sh.entries = history.drop sh.floor
  snapshot : sh.snapshot = replay R R.init (history.take sh.floor)
  /-- Every entry's key holds a receipt, so no key is sequenced twice. -/
  receipts : ∀ e ∈ history, ∃ r, findReceipt sh.receipts e.key = some r
  keys : (history.map (·.key)).Nodup

theorem empty_inv [DecidableEq K] (R : Reducer S C E) : Inv (K := K) R (Shard.empty R) [] where
  numbered := trivial
  head := rfl
  floor := Nat.le_refl _
  entries := by simp [Shard.empty]
  snapshot := by simp [Shard.empty, replay]
  receipts := by simp
  keys := by simp

/-- What `decide` reads is the fold of the whole history, compacted or not. -/
theorem state_is_replay [DecidableEq K] {R : Reducer S C E} {sh : Shard K S C E} {history : List (Entry K E)}
    (h : Inv R sh history) : sh.state R = replay R R.init history := by
  unfold Shard.state
  rw [h.entries, h.snapshot]
  unfold replay
  rw [← List.foldl_append, List.take_append_drop]

theorem held_numbered [DecidableEq K] {R : Reducer S C E} {sh : Shard K S C E} {history : List (Entry K E)}
    (h : Inv R sh history) : Numbered sh.floor sh.entries := by
  have := numbered_drop sh.floor h.numbered (by rw [h.head]; exact h.floor)
  rw [h.entries]; simpa using this

/-- Every operation keeps the invariant, and history only grows. -/
theorem step_inv [DecidableEq K] [DecidableEq C] {R : Reducer S C E} {sh : Shard K S C E} {history : List (Entry K E)}
    (h : Inv R sh history) (op : Op K C) :
    ∃ suffix, Inv R (step R sh op) (history ++ suffix) := by
  cases op with
  | advanceEpoch =>
    exact ⟨[], by
      rw [List.append_nil]
      exact ⟨h.numbered, h.head, h.floor, h.entries, h.snapshot, h.receipts, h.keys⟩⟩
  | compact seq =>
    refine ⟨[], ?_⟩
    rw [List.append_nil]
    simp only [step, compact]
    split
    · rename_i hr
      obtain ⟨m, rfl⟩ : ∃ m, seq = sh.floor + m := ⟨seq - sh.floor, by omega⟩
      have held := held_numbered h
      refine ⟨h.numbered, h.head, hr.2, ?_, ?_, h.receipts, h.keys⟩
      · show sh.entries.filter _ = _
        rw [filter_after held, h.entries, List.drop_drop]
      · show sh.stateThrough R _ = _
        unfold Shard.stateThrough
        rw [filter_through held, h.snapshot, h.entries]
        unfold replay
        rw [← List.foldl_append, ← List.take_add]
    · exact h
  | submit epoch key content =>
    simp only [step, submit]
    split
    · split
      · split <;> exact ⟨[], by rw [List.append_nil]; exact h⟩
      · rename_i hnone
        have fresh : ∀ (answer : Answer) (e : Entry K E), e ∈ history →
            ∃ r, findReceipt ((⟨key, content, answer⟩ : Receipt K C) :: sh.receipts) e.key
              = some r := by
          intro answer e he
          obtain ⟨r, hr⟩ := h.receipts e he
          by_cases hk : key = e.key
          · exact ⟨_, by simp [findReceipt, hk]; rfl⟩
          · refine ⟨r, ?_⟩
            simp only [findReceipt, List.find?_cons, hk, decide_false]
            exact hr
        split
        · exact ⟨[], by rw [List.append_nil]; exact h⟩
        · exact ⟨[], by
            rw [List.append_nil]
            exact ⟨h.numbered, h.head, h.floor, h.entries, h.snapshot, fresh _, h.keys⟩⟩
        · rename_i events _
          refine ⟨[⟨sh.head + 1, sh.epoch, key, events⟩], ?_⟩
          have hfloor : sh.floor ≤ history.length := by rw [h.head]; exact h.floor
          refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
          · refine numbered_append h.numbered ?_
            simp [Numbered, h.head]
          · simp [h.head]
          · exact Nat.le_succ_of_le h.floor
          · show sh.entries ++ _ = _
            rw [List.drop_append_of_le_length hfloor, h.entries]
          · show sh.snapshot = _
            rw [List.take_append_of_le_length hfloor, h.snapshot]
          · intro e he
            rcases List.mem_append.mp he with he | he
            · exact fresh _ e he
            · simp only [List.mem_singleton] at he
              subst he
              exact ⟨_, by simp [findReceipt]; rfl⟩
          · rw [List.map_append, List.nodup_append]
            refine ⟨h.keys, by simp, ?_⟩
            intro a ha b hb
            simp only [List.map_cons, List.map_nil, List.mem_singleton] at hb
            subst hb
            intro e
            subst e
            obtain ⟨x, hx, hxk⟩ := List.mem_map.mp ha
            obtain ⟨r, hr⟩ := h.receipts x hx
            rw [hxk, hnone] at hr
            cases hr
    · exact ⟨[], by rw [List.append_nil]; exact h⟩

theorem run_inv [DecidableEq K] [DecidableEq C] {R : Reducer S C E} (ops : List (Op K C)) {sh : Shard K S C E}
    {history : List (Entry K E)} (h : Inv R sh history) :
    ∃ suffix, Inv R (run R sh ops) (history ++ suffix) := by
  induction ops generalizing sh history with
  | nil => exact ⟨[], by rw [List.append_nil]; exact h⟩
  | cons op ops ih =>
    obtain ⟨s1, h1⟩ := step_inv h op
    obtain ⟨s2, h2⟩ := ih h1
    exact ⟨s1 ++ s2, by rw [← List.append_assoc]; exact h2⟩

/-- **One total order.** From an empty shard, any operations leave a gapless history
that holds each key at most once and folds to the state `decide` reads. -/
theorem run_from_empty [DecidableEq K] [DecidableEq C] (R : Reducer S C E) (ops : List (Op K C)) :
    ∃ history, Inv R (run R (Shard.empty R) ops) history := by
  obtain ⟨suffix, h⟩ := run_inv ops (empty_inv (K := K) R)
  exact ⟨_, h⟩

/-! ## Clients converge -/

/-- A client in step with a history: its state is the fold of exactly the entries it
has applied. -/
def Synced (R : Reducer S C E) (history : List (Entry K E)) (c : Client S) : Prop :=
  c.applied ≤ history.length ∧ c.state = replay R R.init (history.take c.applied)

theorem empty_synced (R : Reducer S C E) (history : List (Entry K E)) :
    Synced R history (Client.empty R) := by
  simp [Synced, Client.empty, replay]

/-- A client stays in step while the shard sequences more. -/
theorem synced_append {R : Reducer S C E} {history suffix : List (Entry K E)} {c : Client S}
    (h : Synced R history c) : Synced R (history ++ suffix) c := by
  refine ⟨by simp; have := h.1; omega, ?_⟩
  rw [h.2, List.take_append_of_le_length h.1]

/-- A pull keeps a client in step, whichever way it is answered: a page of any
length, or the snapshot of any epoch, its own included. -/
theorem pull_synced [DecidableEq K] {R : Reducer S C E} {sh : Shard K S C E} {history : List (Entry K E)}
    (h : Inv R sh history) {c : Client S} (hc : Synced R history c) (limit : Nat) :
    Synced R history (c.pull R sh limit).1 := by
  unfold Client.pull ShardServer.pull
  split
  · rename_i heq
    split at heq
    · rename_i hr
      injection heq with h1 h2 _
      subst h1 h2
      obtain ⟨m, hm⟩ : ∃ m, c.applied = sh.floor + m := ⟨c.applied - sh.floor, by omega⟩
      have hlen := h.head
      refine ⟨by show min _ _ ≤ _; omega, ?_⟩
      show replay R c.state _ = replay R R.init (history.take (min (c.applied + limit) sh.head))
      have hpage : sh.entries.filter (fun e => decide (c.applied < e.seq)) = history.drop c.applied := by
        rw [hm, filter_after (held_numbered h), h.entries, List.drop_drop]
      have htake : history.take (min (c.applied + limit) sh.head)
          = history.take c.applied ++ (history.drop c.applied).take limit := by
        rw [← List.take_add]
        by_cases hle : c.applied + limit ≤ sh.head
        · rw [Nat.min_eq_left hle]
        · rw [Nat.min_eq_right (by omega), ← hlen, List.take_length,
            List.take_of_length_le (by omega)]
      rw [hpage, htake, hc.2]
      unfold replay
      rw [List.foldl_append]
    · cases heq
  · exact ⟨by show sh.floor ≤ _; rw [h.head]; exact h.floor, h.snapshot⟩

/-- **Clients converge.** Two clients in step with one history that have applied the
same number of entries hold the same state, however each got there. -/
theorem same_cursor_same_state {R : Reducer S C E} {history : List (Entry K E)}
    {c₁ c₂ : Client S} (h₁ : Synced R history c₁) (h₂ : Synced R history c₂)
    (h : c₁.applied = c₂.applied) : c₁.state = c₂.state := by
  rw [h₁.2, h₂.2, h]

/-- A pull that says it is done leaves the client holding exactly the shard's state. -/
theorem pull_done_equals_shard [DecidableEq K] {R : Reducer S C E} {sh : Shard K S C E}
    {history : List (Entry K E)} (h : Inv R sh history) {c : Client S}
    (hc : Synced R history c) (limit : Nat) (hd : (c.pull R sh limit).2 = true) :
    (c.pull R sh limit).1.state = sh.state R := by
  have hs := pull_synced h hc limit
  have happlied : (c.pull R sh limit).1.applied = sh.head := by
    unfold Client.pull at hd ⊢
    cases hp : ShardServer.pull sh c.epoch c.applied limit with
    | resync => simp [hp] at hd
    | page entries through done =>
      simp only [hp] at hd ⊢
      unfold ShardServer.pull at hp
      split at hp
      · injection hp with _ h2 h3
        subst h2 h3
        simpa using hd
      · cases hp
  rw [hs.2, happlied, ← h.head, List.take_length, state_is_replay h]

/-- After a snapshot a client is never sent back for the same one: its next pull is a page. -/
theorem resync_then_page [DecidableEq K] (R : Reducer S C E) {sh : Shard K S C E} {history : List (Entry K E)}
    (h : Inv R sh history) (c : Client S) (limit : Nat)
    (hr : ShardServer.pull sh c.epoch c.applied limit = .resync) :
    ShardServer.pull sh (c.pull R sh limit).1.epoch (c.pull R sh limit).1.applied limit
      ≠ .resync := by
  have hc : (c.pull R sh limit).1 = { epoch := sh.epoch, applied := sh.floor, state := sh.snapshot } := by
    unfold Client.pull; rw [hr]
  rw [hc]
  simp [ShardServer.pull, h.floor]

/-! ## Witnesses -/

/-- A reducer that refuses until something was accepted. -/
private def gate : Reducer Nat Bool Unit where
  init := 0
  decide s needsOne := if needsOne ∧ s = 0 then .refused "early" else .accepted [()]
  apply s _ _ := s + 1

/-- Refused, then acceptable, then redelivered: still refused. `Sync.submit` accepts the
redelivery (`Sync.refused_command_can_commit_later`). -/
example :
    let s1 := submit gate (Shard.empty (K := Nat) gate) 0 1 true
    let s2 := submit gate s1.1 0 2 false
    s1.2 = .refused "early" ∧ s2.2 = .accepted 0 1
      ∧ (submit gate s2.1 0 1 true).2 = .refused "early" := by decide

end SmithersState.ShardServer
