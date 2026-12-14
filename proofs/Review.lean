namespace Review

variable {K : Type} [DecidableEq K]

def introduced (left : K → Nat) : List K → List K
  | [] => []
  | k :: ks =>
    if left k = 0 then k :: introduced left ks
    else introduced (fun x => if x = k then left k - 1 else left x) ks

theorem ordered (left : K → Nat) (xs : List K) :
    (introduced left xs).Sublist xs := by
  induction xs generalizing left with
  | nil => exact .slnil
  | cons k ks ih =>
    rw [introduced]
    split
    · exact .cons_cons k (ih _)
    · exact .cons k (ih _)

theorem multiplicity (left : K → Nat) (xs : List K) (x : K) :
    (introduced left xs).count x = xs.count x - left x := by
  induction xs generalizing left with
  | nil => simp [introduced]
  | cons k ks ih =>
    rw [introduced]
    split <;> by_cases h : x = k
    all_goals simp_all [Ne.symm] <;> omega

inductive State where
  | fixed | openIssue | unrunnable
  deriving DecidableEq, Repr

open State

def failed (test inScope unavailable touched earlier newMatches anyMatch : Bool) : State :=
  if test then openIssue
  else if inScope then
    if unavailable then unrunnable
    else if touched || newMatches then openIssue else fixed
  else if (if earlier then newMatches else anyMatch) then openIssue else fixed

theorem fixed_iff (t s u i e n a : Bool) :
    failed t s u i e n a = fixed ↔
      t = false ∧ ((s = true ∧ u = false ∧ i = false ∧ n = false) ∨
      (s = false ∧ ((e = true ∧ n = false) ∨ (e = false ∧ a = false)))) := by
  cases t <;> cases s <;> decide +revert

theorem fallback_iff (t s u i e n a : Bool) :
    failed t s u i e n a = unrunnable ↔ t = false ∧ s = true ∧ u = true := by
  decide +revert

def carry (r : Option State) (self independent : Bool) : Bool :=
  match r with
  | some fixed => false
  | some openIssue => true
  | _ => self || independent

theorem closed_iff (r : Option State) (a b : Bool) :
    carry r a b = false ↔ r = some fixed ∨
      ((r = none ∨ r = some unrunnable) ∧ a = false ∧ b = false) := by
  cases r with
  | none => decide +revert
  | some s => cases s <;> decide +revert

inductive Outcome where
  | absent | passes | fails | unavailable
  deriving DecidableEq

inductive Basis where
  | quoted | proven | inScope
  deriving DecidableEq

def basis (current base : Outcome) (quote test extra touched : Bool) : Option Basis :=
  match current with
  | .passes => none
  | .absent | .unavailable => if quote then some .quoted else none
  | .fails =>
    if quote then some .quoted
    else if base = .unavailable then none
    else if test then if base = .passes then some .proven else none
    else if extra then some .proven
    else if touched then some .inScope else none

theorem quoted_iff (now base : Outcome) (q t e i : Bool) :
    basis now base q t e i = some .quoted ↔ q ∧ now ≠ .passes := by
  cases now <;> simp [basis] <;> grind

theorem proof_iff (now base : Outcome) (q t e i : Bool) :
    basis now base q t e i = some .proven ↔ now = .fails ∧ q = false ∧
      base ≠ .unavailable ∧ ((t ∧ base = .passes) ∨ (t = false ∧ e)) := by
  cases now <;> simp [basis] <;> grind

theorem scope_iff (now base : Outcome) (q t e i : Bool) :
    basis now base q t e i = some .inScope ↔ now = .fails ∧ q = false ∧
      base ≠ .unavailable ∧ t = false ∧ e = false ∧ i := by
  cases now <;> simp [basis] <;> grind


theorem partition (keys : List Nat) (decided : Nat → Bool) :
    ∀ k, k ∈ keys ↔
      (k ∈ keys.filter decided ∨ k ∈ keys.filter (fun x => !decided x)) := by
  intro k
  cases h : decided k <;> simp [h]

theorem disjoint (keys : List Nat) (decided : Nat → Bool) :
    ∀ k ∈ keys.filter decided, k ∉ keys.filter (fun x => !decided x) := by
  simp
  grind

structure Span where
  start : Nat
  stop : Nat

def keep (f : Span) (later : List Span) : Bool :=
  match later with
  | [] => true
  | next :: _ => decide (f.stop ≤ next.start)

theorem innermost_iff (f : Span) (later : List Span)
    (ordered : (f :: later).Pairwise (fun a b => a.start < b.start))
    (valid : ∀ g ∈ later, g.start < g.stop)
    (nestedOrApart : ∀ g ∈ later, g.stop ≤ f.stop ∨ f.stop ≤ g.start) :
    keep f later = true ↔ ¬ ∃ g ∈ later, f.start < g.start ∧ g.stop ≤ f.stop := by
  cases later with
  | nil => simp [keep]
  | cons next rest =>
    rw [List.pairwise_cons] at ordered
    have first := (List.pairwise_cons.mp ordered.2).1
    simp only [keep, decide_eq_true_eq]
    constructor
    · rintro h ⟨g, mem, _, ends⟩
      have pos := valid g mem
      rcases List.mem_cons.mp mem with eq | tail
      · subst g
        omega
      · have lt := first g tail
        omega
    · intro h
      have mem : next ∈ next :: rest := by simp
      exact (nestedOrApart next mem).resolve_left fun ends =>
        h ⟨next, mem, ordered.1 next mem, ends⟩

end Review

def main : IO Unit := do
  for mask in [:128] do
    let bit := Nat.testBit mask
    let result := Review.failed (bit 0) (bit 1) (bit 2) (bit 3) (bit 4) (bit 5) (bit 6)
    IO.println (match result with | .fixed => "fixed" | .openIssue => "open" | .unrunnable => "unrunnable")
