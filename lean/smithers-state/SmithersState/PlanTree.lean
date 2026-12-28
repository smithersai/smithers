import SmithersState.Basic

/-!
# Plan tree: decisions, evolution, and the acyclicity proof

A tree is well formed (`PlanTree.WF`) when every node is `Grounded`: following
parent pointers from it reaches a root in finitely many steps, and every pointer
on the way names a node that exists. `grounded_no_self_ancestor` shows this rules
out cycles. `evolvePlan_preserves_wf` shows every admitted event keeps it.
-/

namespace SmithersState

def findNode (nodes : List PlanNode) (id : Id) : Option PlanNode :=
  nodes.find? (fun n => n.id == id)

/-- `none`: no such node. `some none`: a root. `some (some p)`: child of `p`. -/
def parentOf (nodes : List PlanNode) (id : Id) : Option (Option Id) :=
  (findNode nodes id).map (fun n => n.parent)

/-- Walk parent pointers from `cur`. `some true`: met `target`. `some false`: reached
a root without meeting it. `none`: out of fuel or a dangling pointer. -/
def walk (par : Id → Option (Option Id)) (target : Id) : Nat → Id → Option Bool
  | 0, _ => none
  | fuel + 1, cur =>
    if cur = target then some true
    else match par cur with
      | none => none
      | some none => some false
      | some (some p) => walk par target fuel p

/-- An expected revision is any integer, as TypeScript admits: no tree is at a negative one. -/
def revOk (t : PlanTree) : Option Int → Bool
  | none => true
  | some r => r == t.revision

def mergeAssumptions : List Assumption → List String → List Assumption
  | _, [] => []
  | [], t :: ts => ⟨t, false⟩ :: mergeAssumptions [] ts
  | o :: os, t :: ts => ⟨t, o.verified && o.text == t⟩ :: mergeAssumptions os ts

def toggleAt : List Assumption → Nat → List Assumption
  | [], _ => []
  | a :: as, 0 => { a with verified := !a.verified } :: as
  | a :: as, i + 1 => a :: toggleAt as i

def updateNode (nodes : List PlanNode) (id : Id) (f : PlanNode → PlanNode) : List PlanNode :=
  nodes.map (fun n => if n.id = id then f n else n)

def decideUpsert (t : PlanTree) (id : Id) (parent : Option Id) (title milestone : String)
    (sources assumptions : List String) (dodFast : String) (order : Nat)
    (exp : Option Int) : Decision :=
  if revOk t exp then
    match findNode t.nodes id with
    | some n =>
      if n.parent = parent then
        .accepted [.planNodeUpdated id title milestone sources assumptions dodFast]
      else .refused "parent_mismatch"
    | none =>
      match parent with
      | none => .accepted [.planNodeCreated id none title milestone sources assumptions dodFast order]
      | some p =>
        if (findNode t.nodes p).isSome then
          .accepted [.planNodeCreated id (some p) title milestone sources assumptions dodFast order]
        else .refused "parent_missing"
  else .refused "revision_mismatch"

def decideMove (t : PlanTree) (id : Id) (newParent : Option Id) (order : Nat)
    (exp : Option Int) : Decision :=
  if revOk t exp then
    match findNode t.nodes id with
    | none => .refused "node_missing"
    | some _ =>
      match newParent with
      | none => .accepted [.planNodeMoved id none order]
      | some p =>
        if (findNode t.nodes p).isSome then
          match walk (parentOf t.nodes) id (t.nodes.length + 1) p with
          | some false => .accepted [.planNodeMoved id (some p) order]
          | some true => .refused "cycle"
          | none => .refused "unrooted"
        else .refused "parent_missing"
  else .refused "revision_mismatch"

def decideToggle (t : PlanTree) (id : Id) (index : Int) (exp : Option Int) : Decision :=
  if revOk t exp then
    match findNode t.nodes id with
    | none => .refused "node_missing"
    | some n =>
      if 0 ≤ index ∧ index < n.assumptions.length then .accepted [.assumptionToggled id index.toNat]
      else .refused "assumption_missing"
  else .refused "revision_mismatch"

def decideStatus (t : PlanTree) (id : Id) (status : String) (exp : Option Int) : Decision :=
  if revOk t exp then
    match findNode t.nodes id with
    | none => .refused "node_missing"
    | some _ => .accepted [.nodeStatusSet id status]
  else .refused "revision_mismatch"

def decideAttach (t : PlanTree) (id : Id) (artifactId : String) (exp : Option Int) : Decision :=
  if revOk t exp then
    match findNode t.nodes id with
    | none => .refused "node_missing"
    | some n =>
      if n.artifactIds.contains artifactId then .accepted []
      else .accepted [.artifactAttached id artifactId]
  else .refused "revision_mismatch"

def evolvePlan (t : PlanTree) : Event → PlanTree
  | .planNodeCreated id parent title milestone sources assumptions dodFast order =>
    { revision := t.revision + 1
      nodes := t.nodes ++ [{
        id := id, parent := parent, title := title, milestone := milestone,
        status := "pending", sources := sources,
        assumptions := assumptions.map (fun x => ⟨x, false⟩),
        dodFast := dodFast, artifactIds := [], order := order }] }
  | .planNodeUpdated id title milestone sources assumptions dodFast =>
    { revision := t.revision + 1
      nodes := updateNode t.nodes id (fun n =>
        { n with title := title, milestone := milestone, sources := sources,
                 assumptions := mergeAssumptions n.assumptions assumptions,
                 dodFast := dodFast }) }
  | .planNodeMoved id parent order =>
    { revision := t.revision + 1
      nodes := updateNode t.nodes id (fun n => { n with parent := parent, order := order }) }
  | .assumptionToggled id index =>
    { revision := t.revision + 1
      nodes := updateNode t.nodes id (fun n => { n with assumptions := toggleAt n.assumptions index }) }
  | .nodeStatusSet id status =>
    { revision := t.revision + 1
      nodes := updateNode t.nodes id (fun n => { n with status := status }) }
  | .artifactAttached id artifactId =>
    { revision := t.revision + 1
      nodes := updateNode t.nodes id (fun n => { n with artifactIds := n.artifactIds ++ [artifactId] }) }
  | .messagePosted _ _ _ _ _ _ => t
  | .messageStatusUpdated _ _ => t
  | .messageMetadataUpdated _ _ _ => t
  | .messageBodyUpdated _ _ => t

/-! ## Well-formedness -/

inductive Grounded (par : Id → Option (Option Id)) : Id → Prop where
  | root {n : Id} : par n = some none → Grounded par n
  | step {n m : Id} : par n = some (some m) → Grounded par m → Grounded par n

/-- `Ancestor par a n`: `a` is a strict ancestor of `n`. -/
inductive Ancestor (par : Id → Option (Option Id)) (a : Id) : Id → Prop where
  | direct {n : Id} : par n = some (some a) → Ancestor par a n
  | step {m n : Id} : par n = some (some m) → Ancestor par a m → Ancestor par a n

def WFPar (par : Id → Option (Option Id)) : Prop :=
  ∀ n, par n ≠ none → Grounded par n

def PlanTree.WF (t : PlanTree) : Prop := WFPar (parentOf t.nodes)

theorem Grounded.exists {par : Id → Option (Option Id)} {n : Id}
    (g : Grounded par n) : par n ≠ none := by
  cases g with
  | root h => simp [h]
  | step h _ => simp [h]

/-- Valid parent pointers: a well-formed tree never points at a missing node. -/
theorem wf_parent_exists {par : Id → Option (Option Id)} {n m : Id}
    (hwf : WFPar par) (h : par n = some (some m)) : par m ≠ none := by
  have g := hwf n (by simp [h])
  cases g with
  | root h' => simp [h] at h'
  | step h' gm =>
    rw [h] at h'
    injection h' with h'
    injection h' with h'
    subst h'
    exact gm.exists

theorem Ancestor.extend {par : Id → Option (Option Id)} {a b x : Id}
    (h : Ancestor par a x) (hb : par a = some (some b)) : Ancestor par b x := by
  induction h with
  | direct hx => exact Ancestor.step hx (Ancestor.direct hb)
  | step hx _ ih => exact Ancestor.step hx ih

theorem Ancestor.inv {par : Id → Option (Option Id)} {a n : Id} (h : Ancestor par a n) :
    par n = some (some a) ∨ ∃ m, par n = some (some m) ∧ Ancestor par a m := by
  cases h with
  | direct h => exact Or.inl h
  | step h h' => exact Or.inr ⟨_, h, h'⟩

/-- Acyclicity: a grounded node is never its own strict ancestor. -/
theorem grounded_no_self_ancestor {par : Id → Option (Option Id)} {n : Id}
    (g : Grounded par n) : ¬ Ancestor par n n := by
  induction g with
  | root h =>
    intro ha
    rcases ha.inv with h' | ⟨m', h', _⟩
    · simp [h] at h'
    · simp [h] at h'
  | step h _ ih =>
    intro ha
    rcases ha.inv with h' | ⟨m', h', ha'⟩
    · rw [h] at h'
      injection h' with h'
      injection h' with h'
      subst h'
      exact ih (Ancestor.direct h)
    · rw [h] at h'
      injection h' with h'
      injection h' with h'
      subst h'
      exact ih (Ancestor.extend ha' h)

theorem wf_acyclic {par : Id → Option (Option Id)} (hwf : WFPar par) (n : Id) :
    ¬ Ancestor par n n := by
  intro ha
  have hex : par n ≠ none := by
    rcases ha.inv with h | ⟨m, h, _⟩
    · simp [h]
    · simp [h]
  exact grounded_no_self_ancestor (hwf n hex) ha

/-- Point update of the parent function: what a move or a create does. -/
def setPar (par : Id → Option (Option Id)) (target : Id) (np : Option Id) :
    Id → Option (Option Id) :=
  fun x => if x = target then some np else par x

theorem walk_grounded {par : Id → Option (Option Id)} {target : Id} {np : Option Id} :
    ∀ (fuel : Nat) (cur : Id), walk par target fuel cur = some false →
      Grounded (setPar par target np) cur := by
  intro fuel
  induction fuel with
  | zero => intro cur h; simp [walk] at h
  | succ k ih =>
    intro cur h
    unfold walk at h
    by_cases hc : cur = target
    · simp [hc] at h
    · simp only [hc, ite_false] at h
      cases hp : par cur with
      | none => simp [hp] at h
      | some o =>
        cases o with
        | none => exact Grounded.root (by simp [setPar, hc, hp])
        | some p =>
          simp only [hp] at h
          exact Grounded.step (m := p) (by simp [setPar, hc, hp]) (ih p h)

theorem grounded_setPar_of_target {par : Id → Option (Option Id)} {target : Id}
    {np : Option Id} (hT : Grounded (setPar par target np) target) {m : Id}
    (hm : Grounded par m) : Grounded (setPar par target np) m := by
  induction hm with
  | @root n h =>
    by_cases hn : n = target
    · subst hn; exact hT
    · exact Grounded.root (by simp [setPar, hn, h])
  | @step n k h _ ih =>
    by_cases hn : n = target
    · subst hn; exact hT
    · exact Grounded.step (m := k) (by simp [setPar, hn, h]) ih

theorem grounded_setPar_fresh {par : Id → Option (Option Id)} {target : Id}
    {np : Option Id} (hf : par target = none) {m : Id}
    (hm : Grounded par m) : Grounded (setPar par target np) m := by
  induction hm with
  | @root n h =>
    have hn : n ≠ target := by intro e; subst e; simp [hf] at h
    exact Grounded.root (by simp [setPar, hn, h])
  | @step n k h _ ih =>
    have hn : n ≠ target := by intro e; subst e; simp [hf] at h
    exact Grounded.step (m := k) (by simp [setPar, hn, h]) ih

theorem wf_move {par : Id → Option (Option Id)} {target : Id} {np : Option Id} {fuel : Nat}
    (hwf : WFPar par)
    (hnp : np = none ∨ ∃ p, np = some p ∧ walk par target fuel p = some false) :
    WFPar (setPar par target np) := by
  have hT : Grounded (setPar par target np) target := by
    rcases hnp with h | ⟨p, h, hw⟩
    · subst h; exact Grounded.root (by simp [setPar])
    · subst h; exact Grounded.step (m := p) (by simp [setPar]) (walk_grounded _ _ hw)
  intro n hn
  by_cases hnt : n = target
  · subst hnt; exact hT
  · have hpn : par n ≠ none := by simpa [setPar, hnt] using hn
    exact grounded_setPar_of_target hT (hwf n hpn)

theorem wf_create {par : Id → Option (Option Id)} {target : Id} {np : Option Id}
    (hwf : WFPar par) (hfresh : par target = none)
    (hnp : np = none ∨ ∃ p, np = some p ∧ par p ≠ none) :
    WFPar (setPar par target np) := by
  have hT : Grounded (setPar par target np) target := by
    rcases hnp with h | ⟨p, h, hp⟩
    · subst h; exact Grounded.root (by simp [setPar])
    · subst h
      exact Grounded.step (m := p) (by simp [setPar]) (grounded_setPar_fresh hfresh (hwf p hp))
  intro n hn
  by_cases hnt : n = target
  · subst hnt; exact hT
  · have hpn : par n ≠ none := by simpa [setPar, hnt] using hn
    exact grounded_setPar_fresh hfresh (hwf n hpn)

/-! ## Connecting the list representation to the parent function -/

theorem findNode_id {nodes : List PlanNode} {x : Id} {n : PlanNode}
    (h : findNode nodes x = some n) : n.id = x := by
  have := List.find?_some h
  simpa using this

theorem findNode_map (g : PlanNode → PlanNode) (hg : ∀ n, (g n).id = n.id) (x : Id) :
    ∀ nodes : List PlanNode, findNode (nodes.map g) x = (findNode nodes x).map g := by
  intro nodes
  induction nodes with
  | nil => rfl
  | cons n ns ih =>
    unfold findNode at ih ⊢
    simp only [List.map_cons, List.find?_cons, hg n]
    cases h : (n.id == x) with
    | true => simp
    | false => simpa using ih

theorem findNode_append_single (nodes : List PlanNode) (new : PlanNode) (x : Id) :
    findNode (nodes ++ [new]) x =
      match findNode nodes x with
      | some n => some n
      | none => if new.id = x then some new else none := by
  induction nodes with
  | nil =>
    simp only [findNode, List.nil_append, List.find?_cons, List.find?_nil]
    cases hb : (new.id == x) with
    | true =>
      have : new.id = x := by simpa using hb
      simp [this]
    | false =>
      have : ¬ new.id = x := by simpa using hb
      simp [this]
  | cons n ns ih =>
    unfold findNode at ih ⊢
    simp only [List.cons_append, List.find?_cons]
    cases h : (n.id == x) with
    | true => simp
    | false => simpa using ih

theorem parentOf_updateNode_same (nodes : List PlanNode) (id : Id) (f : PlanNode → PlanNode)
    (hid : ∀ n, (f n).id = n.id) (hp : ∀ n, (f n).parent = n.parent) :
    parentOf (updateNode nodes id f) = parentOf nodes := by
  funext x
  unfold parentOf updateNode
  rw [findNode_map _ (by intro n; by_cases h : n.id = id <;> simp [h, hid]) x nodes]
  cases findNode nodes x with
  | none => rfl
  | some n => by_cases h : n.id = id <;> simp [h, hp]

theorem parentOf_move (nodes : List PlanNode) (id : Id) (np : Option Id) (order : Nat)
    (hex : (findNode nodes id).isSome) :
    parentOf (updateNode nodes id (fun n => { n with parent := np, order := order })) =
      setPar (parentOf nodes) id np := by
  funext x
  unfold parentOf updateNode setPar
  rw [findNode_map _ (by intro n; by_cases h : n.id = id <;> simp [h]) x nodes]
  by_cases hx : x = id
  · subst hx
    cases hf : findNode nodes x with
    | none => simp [hf] at hex
    | some n => simp [findNode_id hf]
  · cases hf : findNode nodes x with
    | none => simp [hx, hf]
    | some n =>
      have : n.id ≠ id := by rw [findNode_id hf]; exact hx
      simp [hx, this, hf]

theorem parentOf_create (nodes : List PlanNode) (new : PlanNode)
    (hfresh : findNode nodes new.id = none) :
    parentOf (nodes ++ [new]) = setPar (parentOf nodes) new.id new.parent := by
  funext x
  unfold parentOf setPar
  rw [findNode_append_single]
  by_cases hx : x = new.id
  · subst hx; simp [hfresh]
  · have hx' : new.id ≠ x := fun e => hx e.symm
    cases hf : findNode nodes x with
    | none => simp [hx, hx', hf]
    | some n => simp [hx, hf]

/-! ## Admitted events preserve well-formedness -/

/-- What `decide` guarantees about an event it emits, relative to the tree it read. -/
def Event.Valid (t : PlanTree) : Event → Prop
  | .planNodeCreated id parent _ _ _ _ _ _ =>
    findNode t.nodes id = none ∧
      (parent = none ∨ ∃ p, parent = some p ∧ parentOf t.nodes p ≠ none)
  | .planNodeMoved id parent _ =>
    (findNode t.nodes id).isSome ∧
      (parent = none ∨
        ∃ p, parent = some p ∧
          walk (parentOf t.nodes) id (t.nodes.length + 1) p = some false)
  | _ => True

theorem evolvePlan_preserves_wf (t : PlanTree) (e : Event) (hwf : t.WF)
    (hv : e.Valid t) : (evolvePlan t e).WF := by
  unfold PlanTree.WF at hwf ⊢
  cases e with
  | planNodeCreated id parent title milestone sources assumptions dodFast order =>
    obtain ⟨hfresh, hnp⟩ := hv
    simp only [evolvePlan]
    rw [parentOf_create _ _ hfresh]
    exact wf_create hwf (by simp [parentOf, hfresh]) hnp
  | planNodeUpdated id title milestone sources assumptions dodFast =>
    simp only [evolvePlan]
    rw [parentOf_updateNode_same]
    · exact hwf
    · intro n; rfl
    · intro n; rfl
  | planNodeMoved id parent order =>
    obtain ⟨hex, hnp⟩ := hv
    simp only [evolvePlan]
    rw [parentOf_move _ _ _ _ hex]
    exact wf_move hwf hnp
  | assumptionToggled id index =>
    simp only [evolvePlan]
    rw [parentOf_updateNode_same]
    · exact hwf
    · intro n; rfl
    · intro n; rfl
  | nodeStatusSet id status =>
    simp only [evolvePlan]
    rw [parentOf_updateNode_same]
    · exact hwf
    · intro n; rfl
    · intro n; rfl
  | artifactAttached id artifactId =>
    simp only [evolvePlan]
    rw [parentOf_updateNode_same]
    · exact hwf
    · intro n; rfl
    · intro n; rfl
  | messagePosted _ _ _ _ _ _ => exact hwf
  | messageStatusUpdated _ _ => exact hwf
  | messageMetadataUpdated _ _ _ => exact hwf
  | messageBodyUpdated _ _ => exact hwf

/-- `decide` emits zero events or exactly one valid event. -/
def ValidEvents (t : PlanTree) (evs : List Event) : Prop :=
  evs = [] ∨ ∃ e, evs = [e] ∧ e.Valid t

theorem decideMove_valid {t : PlanTree} {id : Id} {np : Option Id} {order : Nat}
    {exp : Option Int} {evs : List Event}
    (h : decideMove t id np order exp = .accepted evs) :
    evs = [.planNodeMoved id np order] ∧ Event.Valid t (.planNodeMoved id np order) := by
  unfold decideMove at h
  split at h
  · split at h
    · cases h
    · rename_i n hfind
      split at h
      · injection h with h
        subst h
        exact ⟨rfl, by simp [hfind], Or.inl rfl⟩
      · rename_i p
        split at h
        · split at h
          · rename_i hw
            injection h with h
            subst h
            exact ⟨rfl, by simp [hfind], Or.inr ⟨p, rfl, hw⟩⟩
          · cases h
          · cases h
        · cases h
  · cases h

theorem decideUpsert_valid {t : PlanTree} {id : Id} {parent : Option Id}
    {title milestone : String} {sources assumptions : List String} {dodFast : String}
    {order : Nat} {exp : Option Int} {evs : List Event}
    (h : decideUpsert t id parent title milestone sources assumptions dodFast order exp
      = .accepted evs) : ValidEvents t evs := by
  unfold decideUpsert at h
  split at h
  · split at h
    · split at h
      · injection h with h
        subst h
        exact Or.inr ⟨_, rfl, trivial⟩
      · cases h
    · rename_i hfind
      split at h
      · injection h with h
        subst h
        exact Or.inr ⟨_, rfl, hfind, Or.inl rfl⟩
      · rename_i p
        split at h
        · rename_i hp
          injection h with h
          subst h
          refine Or.inr ⟨_, rfl, hfind, Or.inr ⟨p, rfl, ?_⟩⟩
          unfold parentOf
          cases hf : findNode t.nodes p with
          | none => simp [hf] at hp
          | some n => simp
        · cases h
  · cases h

theorem decideToggle_valid {t : PlanTree} {id : Id} {index : Int} {exp : Option Int}
    {evs : List Event} (h : decideToggle t id index exp = .accepted evs) :
    ValidEvents t evs := by
  unfold decideToggle at h
  split at h
  · split at h
    · cases h
    · split at h
      · injection h with h
        subst h
        exact Or.inr ⟨_, rfl, trivial⟩
      · cases h
  · cases h

theorem decideStatus_valid {t : PlanTree} {id : Id} {status : String} {exp : Option Int}
    {evs : List Event} (h : decideStatus t id status exp = .accepted evs) :
    ValidEvents t evs := by
  unfold decideStatus at h
  split at h
  · split at h
    · cases h
    · injection h with h
      subst h
      exact Or.inr ⟨_, rfl, trivial⟩
  · cases h

theorem decideAttach_valid {t : PlanTree} {id : Id} {artifactId : String} {exp : Option Int}
    {evs : List Event} (h : decideAttach t id artifactId exp = .accepted evs) :
    ValidEvents t evs := by
  unfold decideAttach at h
  split at h
  · split at h
    · cases h
    · split at h
      · injection h with h
        subst h
        exact Or.inl rfl
      · injection h with h
        subst h
        exact Or.inr ⟨_, rfl, trivial⟩
  · cases h

/-! ## Legal moves are admitted

The theorems above say an admitted move is safe. These say a refused one was not
legal: on a well-formed tree a move is refused as a `cycle` exactly when it would
make one, and never as `unrooted`. -/

/-- Every node on the way from `cur` to its root, `cur` first, in a list of known length. -/
inductive Path (par : Id → Option (Option Id)) : Id → List Id → Prop where
  | root {n : Id} : par n = some none → Path par n [n]
  | step {n m : Id} {rest : List Id} : par n = some (some m) → Path par m rest →
      Path par n (n :: rest)

theorem Grounded.path {par : Id → Option (Option Id)} {n : Id} (g : Grounded par n) :
    ∃ l, Path par n l := by
  induction g with
  | root h => exact ⟨_, .root h⟩
  | step h _ ih => obtain ⟨l, hl⟩ := ih; exact ⟨_, .step h hl⟩

theorem Path.mem_exists {par : Id → Option (Option Id)} {n : Id} {l : List Id}
    (p : Path par n l) : ∀ x ∈ l, par x ≠ none := by
  induction p with
  | root h => intro x hx; simp only [List.mem_singleton] at hx; subst hx; simp [h]
  | step h _ ih =>
    intro x hx
    rcases List.mem_cons.mp hx with e | hx
    · subst e; simp [h]
    · exact ih x hx

/-- Every later node of a path is a strict ancestor of its first. -/
theorem Path.tail_ancestor {par : Id → Option (Option Id)} {n : Id} {l : List Id}
    (p : Path par n l) : ∀ x ∈ l.tail, Ancestor par x n := by
  induction p with
  | root h => intro x hx; simp at hx
  | @step n m rest h p' ih =>
    intro x hx
    simp only [List.tail_cons] at hx
    cases p' with
    | root h' =>
      simp only [List.mem_singleton] at hx
      subst hx; exact Ancestor.direct h
    | step h' p'' =>
      rcases List.mem_cons.mp hx with e | hx
      · subst e; exact Ancestor.direct h
      · exact Ancestor.step h (ih x (by simpa using hx))

theorem Path.nodup {par : Id → Option (Option Id)} (hwf : WFPar par) {n : Id} {l : List Id}
    (p : Path par n l) : l.Nodup := by
  induction p with
  | root h => simp
  | step h p' ih =>
    refine List.nodup_cons.mpr ⟨?_, ih⟩
    intro hmem
    exact wf_acyclic hwf _ ((Path.step h p').tail_ancestor _ (by simpa using hmem))

/-- A walk with a step for every node of the path never runs out. -/
theorem walk_path {par : Id → Option (Option Id)} (target : Id) {cur : Id} {l : List Id}
    (p : Path par cur l) : ∀ fuel, l.length ≤ fuel → walk par target fuel cur ≠ none := by
  induction p with
  | root h =>
    intro fuel hf
    cases fuel with
    | zero => simp at hf
    | succ k => unfold walk; split <;> simp [h]
  | step h _ ih =>
    intro fuel hf
    cases fuel with
    | zero => simp at hf
    | succ k =>
      unfold walk
      split
      · simp
      · simp only [h]; exact ih k (by simpa using hf)

/-- A walk that meets its target found an ancestor, or started there. -/
theorem walk_true_ancestor {par : Id → Option (Option Id)} {target : Id} :
    ∀ (fuel : Nat) (cur : Id), walk par target fuel cur = some true →
      cur = target ∨ Ancestor par target cur := by
  intro fuel
  induction fuel with
  | zero => intro cur h; simp [walk] at h
  | succ k ih =>
    intro cur h
    unfold walk at h
    by_cases hc : cur = target
    · exact Or.inl hc
    · simp only [hc, ite_false] at h
      cases hp : par cur with
      | none => simp [hp] at h
      | some o =>
        cases o with
        | none => simp [hp] at h
        | some p =>
          simp only [hp] at h
          rcases ih p h with e | a
          · subst e; exact Or.inr (Ancestor.direct hp)
          · exact Or.inr (Ancestor.step hp a)

theorem parentOf_mem {nodes : List PlanNode} {x : Id} (h : parentOf nodes x ≠ none) :
    x ∈ nodes.map (·.id) := by
  unfold parentOf at h
  cases hf : findNode nodes x with
  | none => simp [hf] at h
  | some n => exact List.mem_map.mpr ⟨n, List.mem_of_find?_eq_some hf, findNode_id hf⟩

theorem nodup_length_le {α : Type} [BEq α] [LawfulBEq α] {l m : List α} (hl : l.Nodup)
    (h : l ⊆ m) : l.length ≤ m.length := by
  induction l generalizing m with
  | nil => simp
  | cons a l ih =>
    obtain ⟨hnot, hl⟩ := List.nodup_cons.mp hl
    have ha : a ∈ m := h (by simp)
    have hsub : l ⊆ m.erase a := by
      intro x hx
      have hne : x ≠ a := by intro e; subst e; exact hnot hx
      exact (List.mem_erase_of_ne hne).mpr (h (by simp [hx]))
    have := ih hl hsub
    rw [List.length_erase_of_mem ha] at this
    have := List.length_pos_of_mem ha
    simp; omega

/-- `nodes.length + 1` steps reach the root of any node of a well-formed tree. -/
theorem walk_never_unrooted {t : PlanTree} (hwf : t.WF) (target p : Id)
    (hp : parentOf t.nodes p ≠ none) :
    walk (parentOf t.nodes) target (t.nodes.length + 1) p ≠ none := by
  obtain ⟨l, hl⟩ := (hwf p hp).path
  refine walk_path target hl _ ?_
  have hsub : l ⊆ t.nodes.map (·.id) := fun x hx => parentOf_mem (hl.mem_exists x hx)
  have := nodup_length_le (hl.nodup hwf) hsub
  simp only [List.length_map] at this
  omega

/-- **`unrooted` is unreachable.** On a well-formed tree a move is never refused for
running out of steps or meeting a dangling parent. -/
theorem decideMove_never_unrooted {t : PlanTree} (hwf : t.WF) (id : Id) (np : Option Id)
    (order : Nat) (exp : Option Int) : decideMove t id np order exp ≠ .refused "unrooted" := by
  unfold decideMove
  split
  · split
    · simp
    · split
      · simp
      · rename_i p
        split
        · rename_i hp
          have hw := walk_never_unrooted hwf id p (by
            unfold parentOf
            cases hf : findNode t.nodes p with
            | none => simp [hf] at hp
            | some n => simp)
          split
          · simp
          · simp
          · rename_i hnone; exact absurd hnone hw
        · simp
  · simp

/-- **A refused cycle is a real one.** The new parent is the node itself or below it. -/
theorem decideMove_cycle_is_real {t : PlanTree} {id : Id} {np : Option Id} {order : Nat}
    {exp : Option Int} (h : decideMove t id np order exp = .refused "cycle") :
    ∃ p, np = some p ∧ (p = id ∨ Ancestor (parentOf t.nodes) id p) := by
  unfold decideMove at h
  split at h
  · split at h
    · simp at h
    · split at h
      · cases h
      · rename_i p
        split at h
        · split at h
          · cases h
          · rename_i hw; exact ⟨p, rfl, walk_true_ancestor _ _ hw⟩
          · simp at h
        · simp at h
  · simp at h

/-! ## Node ids are unique

Lean keeps nodes in a list and TypeScript in a record keyed by id. They hold the
same tree only while ids are unique, which every admitted event keeps. -/

theorem updateNode_ids (nodes : List PlanNode) (id : Id) (f : PlanNode → PlanNode)
    (hf : ∀ n, (f n).id = n.id) : (updateNode nodes id f).map (·.id) = nodes.map (·.id) := by
  simp only [updateNode, List.map_map]
  apply List.map_congr_left
  intro n _
  by_cases h : n.id = id <;> simp [h, hf]

theorem evolvePlan_ids_nodup (t : PlanTree) (e : Event) (hv : e.Valid t)
    (h : (t.nodes.map (·.id)).Nodup) : ((evolvePlan t e).nodes.map (·.id)).Nodup := by
  cases e with
  | planNodeCreated id parent title milestone sources assumptions dodFast order =>
    have hfresh := hv.1
    simp only [evolvePlan, List.map_append, List.map_cons, List.map_nil]
    rw [List.nodup_append]
    refine ⟨h, by simp, ?_⟩
    intro a ha b hb
    simp only [List.mem_singleton] at hb
    subst hb
    intro e
    subst e
    simp only [List.mem_map] at ha
    obtain ⟨n, hn, hid⟩ := ha
    simp only [findNode, List.find?_eq_none] at hfresh
    exact hfresh n hn (by simp [hid])
  | _ => first
    | exact h
    | (simp only [evolvePlan]; rw [updateNode_ids _ _ _ (by intro n; rfl)]; exact h)

theorem empty_wf : ({ revision := 0, nodes := [] } : PlanTree).WF := by
  intro n hn
  simp [parentOf, findNode] at hn

end SmithersState
