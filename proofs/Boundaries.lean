namespace Boundaries

def visible {Path : Type} (excluded : Path → Bool) (ancestry : Path → List Path) (files : List Path) :=
  files.filter fun path => !(ancestry path).any excluded

theorem exclusion_monotone {Path : Type} (before after : Path → Bool)
    (ancestry : Path → List Path) (files : List Path)
    (more : ∀ p, before p = true → after p = true) :
    ∀ p ∈ visible after ancestry files, p ∈ visible before ancestry files := by
  simp only [visible, List.mem_filter]
  grind

theorem same_author {Post Author : Type} [DecidableEq Author] (posts : List Post)
    (author : Post → Author) (a : Author) (p : Post) :
    p ∈ posts.filter (fun x => decide (author x = a)) ↔ p ∈ posts ∧ author p = a := by
  simp

inductive Delivery where
  | blocked | uncertain | verified
  deriving DecidableEq

def publish (target snapshot allowed sent readBack : Bool) : Delivery :=
  if !(target && snapshot && allowed) then .blocked
  else if !sent then .uncertain
  else if readBack then .verified else .uncertain

theorem verified_iff (t s a ok r : Bool) :
    publish t s a ok r = .verified ↔ t ∧ s ∧ a ∧ ok ∧ r := by
  decide +revert

theorem stale_blocks (a ok r : Bool) : publish true false a ok r = .blocked := by
  rfl

def removable (privateRoot ordinaryMarker owned oldEnough : Bool)
    (expected : Nat) (observed : Option Nat) : Bool :=
  privateRoot && ordinaryMarker && owned && oldEnough && observed == some expected

theorem replacement_blocks (root marker owner age : Bool) (id : Nat) (now : Option Nat)
    (different : now ≠ some id) : removable root marker owner age id now = false := by
  simp [removable, different]

def output (status : Nat) (nonempty : Bool) : Option Bool :=
  if (status == 0 || status == 1) && nonempty then some (status == 1) else none

theorem partial_iff (status : Nat) (nonempty : Bool) :
    output status nonempty = some true ↔ status = 1 ∧ nonempty := by
  unfold output
  split <;> simp_all <;> grind

end Boundaries

namespace Shell

inductive Token where
  | code (s : String) | commentStart | newline
  deriving DecidableEq

open Token

def visible : Bool → List Token → List Token
  | _, [] => []
  | _, newline :: tail => newline :: visible false tail
  | _, commentStart :: tail => visible true tail
  | true, code _ :: tail => visible true tail
  | false, code s :: tail => code s :: visible false tail

theorem ignored_until_newline (body rest : List Token) (h : newline ∉ body) :
    visible false (commentStart :: body ++ rest) = visible true rest := by
  induction body with
  | nil => rfl
  | cons t ts ih =>
    cases t <;> simp_all [visible]

theorem preserves_next_line (body rest : List Token) (h : newline ∉ body) :
    visible false (commentStart :: body ++ newline :: rest) = newline :: visible false rest := by
  rw [ignored_until_newline body _ h]
  rfl

theorem no_comment_identity (tokens : List Token) (h : commentStart ∉ tokens) :
    visible false tokens = tokens := by
  induction tokens with
  | nil => rfl
  | cons t ts ih => cases t <;> simp_all [visible]

end Shell

namespace Lifecycle

structure Claim where
  announce : Nat
  scan : Nat
  release : Nat
  ordered : announce ≤ scan ∧ scan < release

def admitted (a b : Claim) := a.scan < b.announce ∨ b.release ≤ a.scan

theorem exclusive (a b : Claim) (ha : admitted a b) (hb : admitted b a) :
    a.release ≤ b.scan ∨ b.release ≤ a.scan := by
  have := a.ordered
  have := b.ordered
  unfold admitted at *
  omega

theorem simultaneous_refusal :
    let a : Claim := ⟨0, 2, 4, by decide⟩
    let b : Claim := ⟨1, 3, 5, by decide⟩
    ¬admitted a b ∧ ¬admitted b a := by
  simp [admitted]

inductive Write (α : Type) where
  | stage (partialData : α)
  | abort
  | replace (complete : α)

def observe {α : Type} (prior : α) : Write α → α
  | .replace value => value
  | _ => prior

theorem no_partial_read {α : Type} (prior : α) (ops : List (Write α)) :
    ops.foldl observe prior = prior ∨ Write.replace (ops.foldl observe prior) ∈ ops := by
  induction ops generalizing prior with
  | nil => exact .inl rfl
  | cons op rest ih =>
    simp only [List.foldl_cons, List.mem_cons]
    specialize ih (observe prior op)
    cases op <;> simp_all [observe] <;> grind

def targets (launcher : Nat) (reachable : List Nat) :=
  reachable.filter (fun g => g > 1 && g != launcher)

theorem exact_targets (launcher group : Nat) (reachable : List Nat) :
    group ∈ targets launcher reachable ↔ group ∈ reachable ∧ group > 1 ∧ group ≠ launcher := by
  simp [targets]

theorem late_child (listed detached : Nat) (different : listed ≠ detached) (safe : 1 < detached) :
    detached ∉ targets 0 [listed] ∧ detached ∈ targets 0 [listed, detached] := by
  simp only [exact_targets, List.mem_cons, List.not_mem_nil]
  grind

def displayed (decoded source visible opacity : Bool) :=
  decoded && source && visible && opacity

theorem displayed_iff (d s v o : Bool) :
    displayed d s v o = true ↔ d ∧ s ∧ v ∧ o := by
  simp [displayed, and_assoc]


inductive Notice where
  | started (group : Nat)
  | ended
  | release

structure Owner where
  handle : Nat
  group : Option Nat

def acquire (state : Option Owner) (fresh : Nat) : Option Owner × Bool :=
  match state with
  | none => (some ⟨fresh, none⟩, true)
  | some _ => (state, false)

def notify (handle : Nat) (state : Option Owner) (event : Notice) : Option Owner :=
  match state with
  | none => none
  | some owner =>
    if owner.handle ≠ handle then state else
    match event with
    | .release => none
    | .started g => some { owner with group := some g }
    | .ended => some { owner with group := none }

theorem acquire_iff_free (s : Option Owner) (fresh : Nat) :
    (acquire s fresh).2 = true ↔ s = none := by
  cases s <;> simp [acquire]

theorem duplicate_keeps_owner (o : Owner) (fresh : Nat) :
    acquire (some o) fresh = (some o, false) := rfl

theorem released_stays_free (o : Owner) (events : List Notice) :
    (Notice.release :: events).foldl (notify o.handle) (some o) = none := by
  simp [notify]
  induction events with
  | nil => rfl
  | cons e es ih => exact ih

theorem stale_notifications (o : Owner) (old : Nat) (different : o.handle ≠ old)
    (events : List Notice) :
    events.foldl (notify old) (some o) = some o := by
  induction events with
  | nil => rfl
  | cons e es ih => simpa [notify, different] using ih

end Lifecycle

namespace Cleanup

structure Entry where
  path : Nat
  registered : Nat
  observed : Option Nat
  succeeds : Bool

def attempts : List Entry → List (Nat × Bool)
  | [] => []
  | e :: es =>
    if e.observed = some e.registered then (e.path, e.succeeds) :: attempts es
    else attempts es

theorem failure_does_not_skip_tail (prior tail : List Entry) (e : Entry)
    (same : e.observed = some e.registered) (failed : e.succeeds = false) :
    attempts (prior ++ e :: tail) = attempts prior ++ (e.path, false) :: attempts tail := by
  induction prior with
  | nil => simp [attempts, same, failed]
  | cons x xs ih =>
    by_cases h : x.observed = some x.registered <;> simp [attempts, h, ih]

theorem exact_attempts (entries : List Entry) (path : Nat) (result : Bool) :
    (path, result) ∈ attempts entries ↔
      ∃ e ∈ entries, e.observed = some e.registered ∧ e.path = path ∧ e.succeeds = result := by
  induction entries with
  | nil => simp [attempts]
  | cons x xs ih =>
    by_cases h : x.observed = some x.registered <;>
      simp [attempts, h, ih, eq_comm (a := path), eq_comm (a := result)] <;> grind

end Cleanup

namespace Head

structure Snapshot where
  commit : Nat
  branch : Option Nat
  deriving DecidableEq

def unchanged (expected : Snapshot) (observations : List (Option Snapshot)) : Bool :=
  observations.all (· == some expected)

theorem unchanged_iff (expected : Snapshot) (observations : List (Option Snapshot)) :
    unchanged expected observations = true ↔ ∀ x ∈ observations, x = some expected := by
  simp [unchanged]

theorem unreadable_blocks (expected : Snapshot) (before after : List (Option Snapshot)) :
    unchanged expected (before ++ none :: after) = false := by
  simp [unchanged]

theorem branch_change_blocks (expected : Snapshot) (branch : Option Nat)
    (different : branch ≠ expected.branch) (before after : List (Option Snapshot)) :
    unchanged expected (before ++ some ⟨expected.commit, branch⟩ :: after) = false := by
  cases expected
  simp_all [unchanged]

theorem intervening_move (a b : Snapshot) (different : b ≠ a) :
    unchanged a [some a, some a] = true ∧ unchanged a [some a, some b, some a] = false := by
  simp [unchanged, different]

def publicationVerified (published : Nat) (initial finalRead : Option Nat) (checksPass : Bool) :=
  initial == some published && checksPass && finalRead == some published

theorem publication_verified_iff (p : Nat) (i f : Option Nat) (v : Bool) :
    publicationVerified p i f v = true ↔ i = some p ∧ f = some p ∧ v := by
  simp [publicationVerified]
  grind

theorem early_check_insufficient (p other : Nat) (different : other ≠ p) :
    publicationVerified p (some p) (some p) true = true ∧
    publicationVerified p (some p) (some other) true = false := by
  simp [publicationVerified, different]

end Head

namespace Relocation

abbrev Bytes := List UInt8

def render (root : Bytes) : List Bytes → Bytes
  | [] => []
  | chunk :: rest => chunk ++ root ++ render root rest

theorem equal_width (source target : Bytes) (same : source.length = target.length)
    (chunks : List Bytes) : (render source chunks).length = (render target chunks).length := by
  induction chunks with
  | nil => rfl
  | cons head tail ih => simp [render, same, ih]

theorem position (root : Bytes) (front suffix : List Bytes) :
    render root (front ++ suffix) = render root front ++ render root suffix := by
  induction front with
  | nil => rfl
  | cons head tail ih => simp [render, ih, List.append_assoc]

theorem boundary (source target : Bytes) (same : source.length = target.length)
    (front suffix : List Bytes) (chunk : Bytes) :
    (render target (front ++ chunk :: suffix)).drop (render source front).length =
      chunk ++ target ++ render target suffix := by
  rw [position, equal_width source target same, List.drop_left]
  rfl

end Relocation

namespace HolderOrder

abbrev Key := Nat × Nat

def precedes (a b : Key) := a.1 < b.1 ∨ (a.1 = b.1 ∧ a.2 ≤ b.2)

def choose (old next : Key) :=
  if next.1 < old.1 ∨ (next.1 = old.1 ∧ next.2 < old.2) then next else old

theorem minimum (first : Key) (rest : List Key) :
    rest.foldl choose first ∈ first :: rest ∧
    ∀ x ∈ first :: rest, precedes (rest.foldl choose first) x := by
  induction rest generalizing first with
  | nil => simp [precedes]
  | cons next rest ih =>
    specialize ih (choose first next)
    simp only [List.foldl_cons, List.mem_cons] at *
    obtain ⟨present, best⟩ := ih
    have bounds : ∀ z, precedes z (choose first next) → precedes z first ∧ precedes z next := by
      intro z
      unfold choose
      split <;> simp only [precedes] <;> omega
    obtain ⟨left, right⟩ := bounds _ (best _ (.inl rfl))
    constructor
    · have picked : choose first next = first ∨ choose first next = next := by
        unfold choose
        split <;> simp
      grind
    · intro x hx
      rcases hx with rfl | rfl | h
      · exact left
      · exact right
      · exact best x (.inr h)

theorem order_independent (a b : Key) (xs ys : List Key)
    (same : (a :: xs).Perm (b :: ys)) :
    xs.foldl choose a = ys.foldl choose b := by
  obtain ⟨ha, la⟩ := minimum a xs
  obtain ⟨hb, lb⟩ := minimum b ys
  have p := la _ (same.mem_iff.mpr hb)
  have q := lb _ (same.mem_iff.mp ha)
  unfold precedes at p q
  exact Prod.ext (by omega) (by omega)

end HolderOrder
