; Model behind test/issueGraphRepair.test.vibe. Run with z3. Expect unsat, sat, sat, sat, unsat.
; This checks the distance formula for a single replaced edge, independently of graph size.
; The VibeLang test checks the implementation against the model on finite inputs.
(set-logic QF_AUFLIA)

; First occurrence wins. Complete the parent map by making 0 and missing IDs point to themselves.
; A distance to a goal is 0 there, otherwise one more than the parent's distance, with -1
; absorbing. A nonnegative distance strictly decreases to the goal. Conversely, induction on
; a finite path to the goal forces that exact distance, so cycles off the path have distance -1.
(define-sort Table () (Array Int Int))
(declare-const edge Table)
(declare-const depth Table)
(declare-const toChild Table)
(declare-const child Int)
(declare-const parent Int)
(declare-const v Int)

(define-fun step ((d Int)) Int (ite (= d (- 1)) (- 1) (+ d 1)))
(define-fun valid ((d Table) (goal Int) (x Int)) Bool
  (and (>= (select d x) (- 1))
       (= (select d x) (ite (= x goal) 0 (step (select d (select edge x)))))))
(define-fun inputs ((x Int)) Bool
  (and (valid depth 0 x) (valid toChild child x)))

; Uniqueness by descent. If two valid tables disagree, at least one is nonnegative there.
; Call that table a. Check that the parent must be another disagreement with a strictly
; smaller nonnegative a value, contradicting a choice of least such value.
(push)
(declare-const a Table)
(declare-const b Table)
(declare-const goal Int)
(define-fun disagreement ((x Int)) Bool
  (and (>= (select a x) 0) (distinct (select a x) (select b x))))
(assert (and (valid a goal v) (valid b goal v) (disagreement v)))
(assert (not (and (disagreement (select edge v))
                  (< (select a (select edge v)) (select a v)))))
(check-sat)
(pop)

; For a present child and a positive candidate parent, check an arbitrary vertex v.
; Only these instances of the old distance equations are needed.
(assert (and (> child 0) (> parent 0) (= (select edge 0) 0)))
(assert (and (inputs 0) (inputs child) (inputs parent) (inputs v) (inputs (select edge v))))

; A legal parent reaches the root without passing through the child. Replacing the edge
; otherwise strands the whole moving subtree, either in a cycle or on a broken chain.
(define-fun legal () Bool (and (>= (select depth parent) 0) (= (select toChild parent) (- 1))))
(define-fun after ((x Int)) Int
  (ite (= (select toChild x) (- 1)) (select depth x)
    (ite legal (+ (select toChild x) 1 (select depth parent)) (- 1))))
(define-fun updated () Table (store edge child parent))

; Non-vacuity checks. Repair the cycle v -> child -> v under a rooted parent,
; try to put a rooted child under its own descendant, then try an absent parent.
(push)
(assert (and (distinct v child parent 0) (= (select edge v) child)
             (= (select edge child) v) (= (select edge parent) 0)))
(assert (and legal (= (select depth v) (- 1)) (= (after v) 3)))
(check-sat)
(pop)
(push)
(assert (and (distinct child parent) (= (select edge child) 0) (= (select edge parent) child)))
(assert (and (not legal) (= (after parent) (- 1))))
(check-sat)
(pop)
(push)
(assert (and (= (select edge child) 0) (= (select edge parent) parent)))
(assert (and (not legal) (= (after child) (- 1))))
(check-sat)
(pop)

; The proposed distances satisfy the new graph's defining equation everywhere, and the
; child is rooted after replacement exactly when the candidate passes the link test.
(assert (not (and (>= (after v) (- 1))
                  (= (after v) (ite (= v 0) 0 (step (after (select updated v)))))
                  (= legal (>= (after child) 0)))))
(check-sat)
