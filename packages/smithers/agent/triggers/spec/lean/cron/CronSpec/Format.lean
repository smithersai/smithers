import CronSpec.Basic

/-!
# Writing a schedule as an expression

A field is written as `*` when unrestricted. Otherwise three or more values in a row at one distance are written as
a range, `1-5` or `0-30/10`, and every other value alone. The seconds field is left out when it is exactly second 0,
unless it is asked for.
-/

namespace CronSpec

/-- The last value of the run that continues from `last` at distance `stride`, and the values after the run. -/
def runFrom (stride : Nat) : (last : Nat) → List Nat → Nat × List Nat
  | last, [] => (last, [])
  | last, value :: rest => if value - last == stride then runFrom stride value rest else (last, value :: rest)

/-- The items of a field, given at least as much fuel as it has values. -/
def formatItems : (fuel : Nat) → List Nat → List String
  | 0, _ => []
  | _, [] => []
  | fuel + 1, [value] => toString value :: formatItems fuel []
  | fuel + 1, [first, second] => toString first :: formatItems fuel [second]
  | fuel + 1, first :: second :: third :: rest =>
    if third - second == second - first then
      let stride := second - first
      let (last, after) := runFrom stride third rest
      (s!"{first}-{last}" ++ (if stride == 1 then "" else s!"/{stride}")) :: formatItems fuel after
    else toString first :: formatItems fuel (second :: third :: rest)

/-- One field as text. -/
def formatSegment (values : List Nat) : String :=
  if values.isEmpty then "*" else ",".intercalate (formatItems values.length values)

/-- A schedule as an expression. -/
def format (cron : Cron) (includeSeconds : Bool) : String :=
  let segments := [cron.seconds, cron.minutes, cron.hours, cron.days, cron.months, cron.weekdays].map formatSegment
  " ".intercalate (if !includeSeconds && cron.seconds == [0] then segments.drop 1 else segments)

theorem run_from_length_le (stride last : Nat) (values : List Nat) :
    (runFrom stride last values).2.length ≤ values.length := by
  induction values generalizing last with
  | nil => simp [runFrom]
  | cons value rest ih =>
    unfold runFrom
    split
    · exact Nat.le_trans (ih value) (Nat.le_succ _)
    · exact Nat.le_refl _

theorem formatItems_fuel (values : List Nat) (fuel₁ fuel₂ : Nat)
    (h₁ : values.length ≤ fuel₁) (h₂ : values.length ≤ fuel₂) :
    formatItems fuel₁ values = formatItems fuel₂ values := by
  have empty (fuel : Nat) : formatItems fuel [] = [] := by
    cases fuel <;> rfl
  induction fuel₁ generalizing values fuel₂ with
  | zero =>
    have hnil : values = [] := List.length_eq_zero_iff.mp (Nat.eq_zero_of_le_zero h₁)
    subst values
    exact (empty fuel₂).symm
  | succ fuel₁ ih =>
    cases fuel₂ with
    | zero =>
      have hnil : values = [] := List.length_eq_zero_iff.mp (Nat.eq_zero_of_le_zero h₂)
      subst values
      exact empty (fuel₁ + 1)
    | succ fuel₂ =>
      cases values with
      | nil => rfl
      | cons first tail =>
        cases tail with
        | nil => simp [formatItems, empty]
        | cons second tail =>
          cases tail with
          | nil =>
            have ht₁ : [second].length ≤ fuel₁ := Nat.le_of_succ_le_succ h₁
            have ht₂ : [second].length ≤ fuel₂ := Nat.le_of_succ_le_succ h₂
            simpa only [formatItems] using
              congrArg (List.cons (toString first)) (ih [second] fuel₂ ht₁ ht₂)
          | cons third rest =>
            have ht₁ : (second :: third :: rest).length ≤ fuel₁ :=
              Nat.le_of_succ_le_succ h₁
            have ht₂ : (second :: third :: rest).length ≤ fuel₂ :=
              Nat.le_of_succ_le_succ h₂
            by_cases hstep : third - second == second - first
            · cases hrun : runFrom (second - first) third rest with
              | mk last after =>
                have hafter : after.length ≤ rest.length := by
                  have h := run_from_length_le (second - first) third rest
                  rw [hrun] at h
                  exact h
                have hrest : rest.length ≤ (second :: third :: rest).length :=
                  Nat.le_trans (Nat.le_succ rest.length) (Nat.le_succ (rest.length + 1))
                have ha₁ : after.length ≤ fuel₁ :=
                  Nat.le_trans hafter (Nat.le_trans hrest ht₁)
                have ha₂ : after.length ≤ fuel₂ :=
                  Nat.le_trans hafter (Nat.le_trans hrest ht₂)
                simp [formatItems, hstep, hrun, ih after fuel₂ ha₁ ha₂]
            · simpa [formatItems, hstep] using
                congrArg (List.cons (toString first))
                  (ih (second :: third :: rest) fuel₂ ht₁ ht₂)

end CronSpec
