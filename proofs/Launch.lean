namespace Launch

inductive Step where
  | implement | reread | resumeWork | inspectTree | repair | stop | done
  deriving DecidableEq, BEq

open Step

inductive Verdict where
  | missing | accepted | rejected | invalid
  deriving DecidableEq

def conflicts (verdict : Verdict) (required : Nat) :=
  match verdict with
  | .missing => false
  | .accepted => required != 0
  | .rejected => required == 0
  | .invalid => true

theorem inconsistent_iff (verdict : Verdict) (n : Nat) :
    conflicts verdict n = true ↔
      verdict = .invalid ∨ (verdict = .accepted ∧ 0 < n) ∨ (verdict = .rejected ∧ n = 0) := by
  cases verdict <;> simp [conflicts] <;> omega

def next (conflict finished read failed running retried command current required stalled media agreed checkRequired passed : Bool) : Step :=
  if conflict then stop
  else if !finished then implement
  else if !read then reread
  else if failed then
    if running && (retried || !command) then stop else resumeWork
  else if !current then inspectTree
  else if required then
    if stalled then stop else repair
  else if !media then inspectTree
  else if !agreed then stop
  else if checkRequired && !passed then stop
  else done

theorem done_iff (bad f r x run retry cmd c req stalled m a need pass : Bool) :
    next bad f r x run retry cmd c req stalled m a need pass = done ↔
    bad = false ∧ f ∧ r ∧ x = false ∧ c ∧ req = false ∧ m ∧ a ∧ (need → pass) := by
  unfold next
  grind

theorem conflict_stops (f r x run retry cmd c req stalled m a need pass : Bool) :
    next true f r x run retry cmd c req stalled m a need pass = stop := by
  rfl

theorem failed_retry_iff (run retry cmd c req stalled m a need pass : Bool) :
    next false true true true run retry cmd c req stalled m a need pass = resumeWork ↔
    (run = false ∨ (retry = false ∧ cmd = true)) := by
  cases run <;> cases retry <;> cases cmd <;> simp [next]

theorem timeout_stops (cmd c req stalled m a need pass : Bool) :
    next false true true true true true cmd c req stalled m a need pass = stop := by
  simp [next]

def checkAfter (previous : Bool) (newFailure : Option Bool) := newFailure.getD previous

theorem failure_persists (results : List (Option Bool)) (h : some false ∉ results) :
    results.foldl checkAfter true = true := by
  induction results with
  | nil => rfl
  | cons x xs ih =>
    simp only [List.mem_cons, not_or] at h
    have hx : checkAfter true x = true := by cases x with
      | none => rfl
      | some b => cases b <;> simp_all [checkAfter]
    rw [List.foldl_cons, hx, ih h.2]

def newUsage (baseline total : Nat) := total - baseline

theorem usage_accounting (baseline total : Nat) :
    baseline + newUsage baseline total = max baseline total := by
  unfold newUsage
  omega

theorem usage_over_turns (totals : List Nat) (baseline : Nat) :
    (totals.foldl (fun p t => (max p.1 t, p.2 + newUsage p.1 t)) (baseline, 0)).2 + baseline =
      totals.foldl max baseline := by
  suffices h : ∀ b n : Nat,
      (totals.foldl (fun p t => (max p.1 t, p.2 + newUsage p.1 t)) (b, n)).2 + b =
        totals.foldl max b + n by simpa using h baseline 0
  induction totals with
  | nil => intros; simp [Nat.add_comm]
  | cons t ts ih =>
    intro b n
    simp only [List.foldl_cons]
    have h := ih (max b t) (n + newUsage b t)
    have := usage_accounting b t
    omega

def consecutiveStop (last nextStep : Step) := last == nextStep

theorem alternating_counterexample (n : Nat) :
    let step := fun i : Nat => if i % 2 = 0 then repair else inspectTree
    consecutiveStop (step n) (step (n+1)) = false := by
  dsimp [consecutiveStop]
  split <;> split <;> first | rfl | omega

def checksPass (success : Bool) (buckets : List Bool) :=
  success && !buckets.isEmpty && buckets.all id

theorem ready_requires_all (success : Bool) (bs : List Bool) :
    checksPass success bs = true ↔ success ∧ bs ≠ [] ∧ ∀ b ∈ bs, b = true := by
  simp [checksPass, and_assoc]

end Launch

namespace Evidence

inductive Outcome where
  | passed | failed | other
  deriving DecidableEq

structure Check where
  tree : Nat
  outcome : Outcome
  exitCode : Option Int
  isolated : Bool

def certified (tree : Nat) (records : List Check) : Bool :=
  match records.getLast? with
  | none => false
  | some c => tree != 0 && tree == c.tree && c.outcome == .passed && c.exitCode == some 0 && c.isolated

theorem only_last (tree : Nat) (history : List Check) (c : Check) :
    certified tree (history ++ [c]) = true ↔
      tree ≠ 0 ∧ c.tree = tree ∧ c.outcome = .passed ∧ c.exitCode = some 0 ∧ c.isolated := by
  simp [certified, and_assoc] <;> grind

def failed (records : List Check) : Bool :=
  records.getLast?.any fun c => c.outcome == .failed

theorem failed_iff (history : List Check) (c : Check) :
    failed (history ++ [c]) = true ↔ c.outcome = .failed := by
  simp [failed]

theorem failure_excludes_certificate (records : List Check) (tree : Nat)
    (h : failed records) : certified tree records = false := by
  cases e : records.getLast? <;> simp [failed, certified, e] at * <;> grind

theorem unique_tree (records : List Check) (a b : Nat)
    (ha : certified a records) (hb : certified b records) : a = b := by
  cases e : records.getLast? <;> simp [certified, e] at * <;> grind

theorem prefix_irrelevant (history : List Check) (c : Check) (tree : Nat) :
    (failed (history ++ [c]), certified tree (history ++ [c])) =
      (failed [c], certified tree [c]) := by
  simp [failed, certified]

theorem unknown_after_failure (history : List Check) (tree : Nat) :
    let prior := history ++ [⟨tree, .failed, some 1, false⟩]
    let later := prior ++ [⟨tree, .other, none, false⟩]
    failed prior ∧ ¬failed later ∧ ¬certified tree later := by
  simp [failed, certified]

def unverified (records : List Check) : Bool :=
  records.getLast?.any fun c => c.outcome == .other || (c.outcome == .passed && c.exitCode != some 0)

theorem unknown_stops (history : List Check) (tree : Nat) (code : Option Int)
    (conflict f r x run retry cmd current req stalled media agreed need pass : Bool) :
    let records := history ++ [⟨tree, .other, code, false⟩]
    Launch.next (conflict || unverified records) f r x run retry cmd current req stalled media
      agreed need pass = .stop := by
  simp [unverified, Launch.conflict_stops]

theorem inconsistent_pass_stops (history : List Check) (tree : Nat) (code : Option Int)
    (h : code ≠ some 0)
    (conflict f r x run retry cmd current req stalled media agreed need pass : Bool) :
    let records := history ++ [⟨tree, .passed, code, false⟩]
    Launch.next (conflict || unverified records) f r x run retry cmd current req stalled media
      agreed need pass = .stop := by
  simp [unverified, show (code != some 0) = true from bne_iff_ne.mpr h, Launch.conflict_stops]

def reusable (required present sameTree sameScript sameIssue passed numbered zero valid : Bool) :=
  if !required && !present then false
  else present && sameTree && sameScript && sameIssue && passed && numbered && zero && valid

theorem reuse_iff (r p t s i ok n z valid : Bool) :
    reusable r p t s i ok n z valid = true ↔ p ∧ t ∧ s ∧ i ∧ ok ∧ n ∧ z ∧ valid := by
  cases p <;> simp [reusable, and_assoc]

def commitDone (base head : Nat) (published : Option Nat) (parents : List Nat) :=
  published == some head || parents == [published.getD base]

theorem first_commit (base head : Nat) (parents : List Nat) :
    commitDone base head none parents = true ↔ parents = [base] := by
  simp [commitDone]

theorem after_publish (base head prior : Nat) (parents : List Nat) :
    commitDone base head (some prior) parents = true ↔ prior = head ∨ parents = [prior] := by
  simp [commitDone]

def permission (prior prohibit allow : Bool) := if prohibit then true else if allow then false else prior

theorem no_implicit_release (prohibit : Bool) : permission true prohibit false = true := by
  cases prohibit <;> rfl

end Evidence

namespace Session

def provider (recorded requested : Option Nat) (fallback : Nat) : Option Nat :=
  match recorded with
  | none => some (requested.getD fallback)
  | some prior => if requested.isNone || requested == some prior then some prior else none

theorem pinned (prior fallback : Nat) (requested : Option Nat) :
    provider (some prior) requested fallback = some prior ↔
      requested = none ∨ requested = some prior := by
  cases requested <;> simp [provider]

theorem mismatch (prior other fallback : Nat) (h : other ≠ prior) :
    provider (some prior) (some other) fallback = none := by
  simp [provider, h]

inductive Phase where
  | absent | started | finished
  deriving DecidableEq

def phase (id timestamp : Bool) :=
  if !id then Phase.absent else if timestamp then Phase.finished else Phase.started

theorem absent_iff (id timestamp : Bool) :
    phase id timestamp = .absent ↔ ¬id := by
  decide +revert

theorem started_iff (id timestamp : Bool) :
    phase id timestamp = .started ↔ id ∧ ¬timestamp := by
  decide +revert

theorem finished_iff (id timestamp : Bool) :
    phase id timestamp = .finished ↔ id ∧ timestamp := by
  decide +revert

end Session

namespace Convergence

inductive Base where
  | fails | unrunnable | passes | absent
  deriving DecidableEq

def eligible (base : Base) (fails quoted nonblank test fresh : Bool) :=
  quoted && nonblank && test && fresh && fails && (base == .fails || base == .unrunnable)

def settles (prior : List Bool) (latest : Bool) :=
  latest && decide (2 ≤ prior.count true)

theorem third_iff (prior : List Bool) (latest : Bool) :
    settles prior latest ↔ latest ∧ 3 ≤ (prior ++ [latest]).count true := by
  cases latest <;> simp [settles, List.count_append]

theorem incomparable_iff (fails quoted nonblank test fresh : Bool) :
    eligible .unrunnable fails quoted nonblank test fresh ↔
    fails ∧ quoted ∧ nonblank ∧ test ∧ fresh := by
  decide +revert

theorem older_hits_insufficient (prior : List Bool) : settles prior false = false := by
  rfl

def ordered (rounds : List Nat) := decide (rounds = List.range' 1 rounds.length)

theorem unique_rounds (rounds : List Nat) (h : ordered rounds) : rounds.Nodup := by
  simp [ordered] at h
  rw [h]
  exact List.nodup_range' _ (by decide)

theorem append_round (rounds : List Nat) (n : Nat) :
    ordered (rounds ++ [n]) ↔ ordered rounds ∧ n = rounds.length + 1 := by
  simp [ordered, List.range'_concat, Nat.add_comm]

theorem invalid_order_stops (rounds : List Nat) (h : ¬ordered rounds)
    (conflict f r x run retry cmd current req stalled media agreed need pass : Bool) :
    Launch.next (conflict || !ordered rounds) f r x run retry cmd current req stalled media
      agreed need pass = .stop := by
  simp [h, Launch.conflict_stops]

theorem duplicate_round_counterexample :
    let rounds := [1, 1, 2]
    settles (rounds.dropLast.map fun _ => true) true ∧ rounds.eraseDups.length < 3 ∧ ¬ordered rounds := by
  decide

end Convergence

namespace Budget

inductive Decision where
  | implement | reread | resumeWork | review | capture | repair | stop | done
  deriving BEq

inductive Exit where
  | done | stopped | exhausted | repeated
  deriving DecidableEq

def run (plan : Nat → Decision) (used remaining : Nat) : Nat × Exit :=
  match plan used with
  | .done => (used, .done)
  | .stop => (used, .stopped)
  | action =>
    match remaining with
    | 0 => (used, .exhausted)
    | n + 1 =>
      if used > 0 && action == plan (used - 1) then (used, .repeated)
      else run plan (used + 1) n

theorem bounded (plan : Nat → Decision) (used remaining : Nat) :
    used ≤ (run plan used remaining).1 ∧ (run plan used remaining).1 ≤ used + remaining := by
  induction remaining generalizing used with
  | zero => rw [run]; split <;> simp
  | succ n ih =>
    have h := ih (used + 1)
    rw [run]
    split <;> simp <;> split <;> omega

theorem exhausted_at_limit (plan : Nat → Decision) (used remaining : Nat)
    (h : (run plan used remaining).2 = .exhausted) :
    (run plan used remaining).1 = used + remaining := by
  induction remaining generalizing used with
  | zero => have := bounded plan used 0; omega
  | succ n ih =>
    rw [run] at h ⊢
    split <;> simp_all
    split <;> simp_all
    omega

theorem completion_first (plan : Nat → Decision) (n remaining : Nat) (h : plan n = .done) :
    run plan n remaining = (n, .done) := by
  rw [run, h]

theorem stop_first (plan : Nat → Decision) (n remaining : Nat) (h : plan n = .stop) :
    run plan n remaining = (n, .stopped) := by
  rw [run, h]

theorem advance_iff (plan : Nat → Decision) (n remaining : Nat)
    (hd : plan n ≠ .done) (hs : plan n ≠ .stop) :
    n < (run plan n remaining).1 ↔
      remaining > 0 ∧ (n = 0 ∨ (plan n == plan (n - 1)) = false) := by
  rw [run]
  split
  · contradiction
  · contradiction
  · cases remaining with
    | zero => simp
    | succ k =>
      have := (bounded plan (n + 1) k).1
      simp only [Nat.succ_pos, true_and]
      split <;> simp_all <;> grind

def observation (used : Nat) (previous next : Decision) : String :=
  let plan := fun i => if i < used then previous else if i = used then next else Decision.done
  let (count, result) := run plan used (20 - used)
  if count > used then "call" else
    match result with
    | .done => "done"
    | .stopped => "stopped"
    | .exhausted => "step-limit"
    | .repeated => "no-progress"

theorem alternating_limit :
    run (fun n => if n % 2 = 0 then .repair else .review) 0 20 = (20, .exhausted) := by
  decide

end Budget

namespace Capture

def firstFree (used : List Nat) (start : Nat) : Nat :=
  if h : start ∈ used then firstFree (used.erase start) (start + 1) else start
termination_by used.length
decreasing_by
  rw [List.length_erase_of_mem h]
  have := List.length_pos_of_mem h
  omega

theorem first_free_spec (used : List Nat) (start : Nat) :
    let n := firstFree used start
    start ≤ n ∧ n ≤ start + used.length ∧ n ∉ used ∧ ∀ i, start ≤ i → i < n → i ∈ used := by
  induction used, start using firstFree.induct with
  | case1 used start h ih =>
    rw [firstFree, dite_eq_left h]
    dsimp only at ih ⊢
    have len := List.length_erase_of_mem h
    have pos := List.length_pos_of_mem h
    refine ⟨by omega, by omega, ?_, ?_⟩
    · exact fun mem => ih.2.2.1 ((List.mem_erase_of_ne (by omega)).mpr mem)
    · intro i lo hi
      by_cases e : i = start
      · exact e.symm ▸ h
      · exact (List.mem_erase_of_ne e).mp (ih.2.2.2 i (by omega) hi)
  | case2 used start h => rw [firstFree, dite_eq_right h]; simp [h]; omega

def allocate (used : List Nat) (limit : Nat) :=
  let highest := used.foldl max 0
  if highest < limit then highest + 1 else firstFree used 1

theorem fresh (used : List Nat) (limit : Nat) (space : used.length < limit) :
    let n := allocate used limit
    0 < n ∧ n ≤ limit ∧ n ∉ used := by
  unfold allocate
  dsimp only
  split
  · rename_i h
    refine ⟨by omega, by omega, ?_⟩
    intro mem
    rw [List.foldl_max] at mem
    cases eq : used.max? with
    | none => simp [List.max?_eq_none_iff.mp eq] at mem
    | some m =>
      rw [eq] at mem
      have := (List.max?_eq_some_iff.mp eq).2 _ mem
      simp at this
      omega
  · have := first_free_spec used 1
    exact ⟨this.1, by dsimp only at this; omega, this.2.2.1⟩

inductive Plan where
  | skip | same | different | missing | invalid | failed
  deriving DecidableEq

inductive Action where
  | done | review | capture | resumeWork | damaged | unfinished | stuck
  deriving DecidableEq

def route (plan : Plan) (current running clean unreadable unchanged retried : Bool) : Action :=
  if current && (plan == .skip || plan == .same) then .done
  else if current && !running && plan == .invalid then .damaged
  else if !clean then if unreadable || unchanged then .unfinished else .resumeWork
  else match plan with
    | .skip | .same | .different => .review
    | .missing | .invalid => .capture
    | .failed => if retried then .stuck else .resumeWork

theorem complete_iff (p : Plan) (c r d u s t : Bool) :
    route p c r d u s t = .done ↔ c ∧ (p = .skip ∨ p = .same) := by
  cases p <;> decide +revert

theorem failed_once (c r u s t : Bool) :
    route .failed c r true u s t = if t then .stuck else .resumeWork := by
  cases t <;> decide +revert

theorem invalid_blocks (d u s t : Bool) :
    route .invalid true false d u s t = .damaged := by rfl

theorem different_requires_review (c r u s t : Bool) :
    route .different c r true u s t = .review := by decide +revert

theorem recapture_requires_review (shots reviews : List Nat) (limit old : Nat)
    (space : (shots ++ reviews).length < limit) (reviewed : old ∈ reviews) (c r u s t : Bool) :
    let n := allocate (shots ++ reviews) limit
    route (if n = old then .same else .different) c r true u s t = .review := by
  have notUsed := (fresh _ _ space).2.2
  have ne : allocate (shots ++ reviews) limit ≠ old := by
    intro eq
    exact notUsed (eq.symm ▸ List.mem_append_right shots reviewed)
  simp [ne, different_requires_review]

end Capture

namespace Stack

inductive Decision where
  | done | uncommitted | restack (onto : Nat)
  deriving DecidableEq

def decideHead (base : Nat) (published : Option Nat) (head : Nat) (parents : List Nat) : Decision :=
  let onto := published.getD base
  if published = some head ∨ parents = [onto] then .done
  else if head = onto then .uncommitted
  else .restack onto

theorem done_iff (base head : Nat) (published : Option Nat) (parents : List Nat) :
    decideHead base published head parents = .done ↔
      published = some head ∨ parents = [published.getD base] := by
  unfold decideHead
  dsimp
  split <;> simp_all <;> split <;> simp

theorem restack_iff (base head onto : Nat) (published : Option Nat) (parents : List Nat) :
    decideHead base published head parents = .restack onto ↔
      onto = published.getD base ∧ head ≠ onto ∧ parents ≠ [onto] := by
  cases published <;> simp [decideHead] <;> grind

theorem merge_needs_restack (base head left right : Nat) (more : List Nat)
    (published : Option Nat) (moved : head ≠ published.getD base) :
    decideHead base published head (left :: right :: more) = .restack (published.getD base) := by
  apply (restack_iff ..).mpr
  simp [moved]

theorem published_stays_done (base head : Nat) (parents : List Nat) :
    decideHead base (some head) head parents = .done := by
  simp [decideHead]

end Stack

namespace Restrictions

inductive Field where
  | absent | off | on | invalid
  deriving DecidableEq

open Field

def decode : List Field → Option (List Bool)
  | [] => some []
  | invalid :: _ => none
  | value :: rest => (decode rest).map (decide (value = on) :: ·)

theorem valid_iff (fields : List Field) :
    (decode fields).isSome = true ↔ invalid ∉ fields := by
  induction fields with
  | nil => simp [decode]
  | cons f fs ih => cases f <;> simp [decode, ih]

theorem enabled (fields : List Field) (valid : invalid ∉ fields) :
    decode fields = some (fields.map fun f => decide (f = on)) := by
  induction fields with
  | nil => rfl
  | cons f fs ih =>
    simp at valid
    cases f <;> simp_all [decode]

end Restrictions

namespace Pull

structure Target where
  repo : Nat
  number : Nat
  deriving DecidableEq

def safe (repo : Nat) (t : Target) : Bool :=
  decide (t.repo = repo ∧ 0 < t.number ∧ t.number ≤ 9007199254740991)

def checked (repo : Nat) (created : Target) (seen : Option Target) :=
  safe repo created && seen == some created

def record (repo : Nat) (created : Target) (media : Bool) (before after : Option Target) :=
  (!media || checked repo created before) && checked repo created after

theorem attach_iff (repo : Nat) (created : Target) (seen : Option Target) :
    checked repo created seen = true ↔
    created.repo = repo ∧ 0 < created.number ∧ created.number ≤ 9007199254740991 ∧ seen = some created := by
  simp [checked, safe, and_assoc]

theorem record_iff (repo : Nat) (created : Target) (media : Bool) (before after : Option Target) :
    record repo created media before after = true ↔
    safe repo created ∧ (media → before = some created) ∧ after = some created := by
  cases media <;> simp [record, checked] <;> grind

theorem swapped (repo : Nat) (created other : Target) (diff : other ≠ created)
    (media : Bool) (before : Option Target) :
    record repo created media before (some other) = false := by
  simp [record, checked, diff]

structure Observation where
  actual : Target
  url : Option Target
  opened : Bool

def matchesTarget (t : Target) (o : Observation) :=
  o.actual == t && o.url == some t && o.opened

def confirmed (repo : Nat) (t : Target) (reads : List Observation) :=
  safe repo t && !reads.isEmpty && reads.all (matchesTarget t)

theorem confirmed_iff (repo : Nat) (t : Target) (reads : List Observation) :
    confirmed repo t reads = true ↔
      safe repo t ∧ reads ≠ [] ∧ ∀ o ∈ reads, o.actual = t ∧ o.url = some t ∧ o.opened := by
  simp [confirmed, matchesTarget, and_assoc]

theorem mismatch_persists (repo : Nat) (t : Target) (before after : List Observation)
    (bad : Observation) (h : matchesTarget t bad = false) :
    confirmed repo t (before ++ bad :: after) = false := by
  simp [confirmed, h]

theorem no_read (repo : Nat) (t : Target) : confirmed repo t [] = false := by
  simp [confirmed]

end Pull

namespace CI

inductive Bucket where
  | pass | pending | blocked | invalid
  deriving DecidableEq

open Bucket

def classify (rows : List Bucket) (ok : Bool) : String :=
  if rows.isEmpty then "no-checks"
  else if invalid ∈ rows then "pulls-unreadable"
  else if blocked ∈ rows then "checks-failed"
  else if pending ∈ rows then "checks-pending"
  else if ok then "pass" else "pulls-unreadable"

theorem pass_iff (rows : List Bucket) (ok : Bool) :
    classify rows ok = "pass" ↔ rows ≠ [] ∧ ok ∧ ∀ b ∈ rows, b = pass := by
  have all : (∀ b ∈ rows, b = pass) ↔ invalid ∉ rows ∧ blocked ∉ rows ∧ pending ∉ rows := by
    constructor
    · intro h
      grind
    · intro h b m
      cases b <;> grind
  rw [all]
  unfold classify
  simp only [List.isEmpty_iff]
  grind

theorem failure_first (rows : List Bucket) (ok : Bool) (valid : invalid ∉ rows) (bad : blocked ∈ rows) :
    classify rows ok = "checks-failed" := by
  have ne : rows ≠ [] := by intro h; simp [h] at bad
  simp [classify, valid, bad, ne]

end CI

namespace Verification

def missingReply (body session : Bool) : String :=
  if !body then "missing-result" else if !session then "missing-session" else "received"

theorem consumes_iff (b s : Bool) :
    missingReply b s = "received" ↔ b ∧ s := by
  cases b <;> cases s <;> decide

def correction (stale violation : Bool) : String :=
  if stale then "retry" else if violation then "correction-failed" else "rechecking"

theorem terminal_correction_iff (s v : Bool) :
    correction s v = "correction-failed" ↔ ¬s ∧ v := by
  cases s <;> cases v <;> decide

def unexecuted (fresh nonzero empty repeated : Bool) : String :=
  if fresh && nonzero && empty then
    if repeated then "recheck" else "retry"
  else "ordinary"

theorem recheck_iff (f n e r : Bool) :
    unexecuted f n e r = "recheck" ↔ f ∧ n ∧ e ∧ r := by
  cases f <;> cases n <;> cases e <;> cases r <;> decide

def resolve (doubts objections reconsidered tests : Bool) : String :=
  if doubts || objections then
    if reconsidered then "stop" else "reconsider"
  else if tests then "accept" else if reconsidered then "missing" else "reconsider"

theorem accept_iff (d o r t : Bool) :
    resolve d o r t = "accept" ↔ ¬d ∧ ¬o ∧ t := by
  cases d <;> cases o <;> cases r <;> cases t <;> decide

theorem bounded (d o t : Bool) : resolve d o true t ≠ "reconsider" := by
  cases d <;> cases o <;> cases t <;> decide

def joinTests (current testsOnly present applicable : Bool) : String :=
  if !current then "stale" else if !testsOnly then "reject" else if present then "joined" else if applicable then "apply" else "conflict"

theorem apply_iff (current testsOnly present applicable : Bool) :
    joinTests current testsOnly present applicable = "apply" ↔ current ∧ testsOnly ∧ ¬present ∧ applicable := by
  cases current <;> cases testsOnly <;> cases present <;> cases applicable <;> decide

theorem reject_mixed (present applicable : Bool) :
    joinTests true false present applicable = "reject" := rfl

theorem stale (testsOnly present applicable : Bool) :
    joinTests false testsOnly present applicable = "stale" := rfl

def matchingWork (base agreement generation verification : Bool) : Bool :=
  base && agreement && generation && verification

theorem late_work_rejected (base agreement verification : Bool) :
    matchingWork base agreement false verification = false := by
  simp [matchingWork]

def joinedOutcome (fresh covered executed passed confirmed defect : Bool) : String :=
  if !fresh then "stale" else if !covered then "verification" else if !executed then "unexecuted" else if !passed || defect then "repair" else if confirmed then "review" else "unexecuted"

theorem review_iff (fresh covered executed passed confirmed defect : Bool) :
    joinedOutcome fresh covered executed passed confirmed defect = "review" ↔ fresh ∧ covered ∧ executed ∧ passed ∧ confirmed ∧ ¬defect := by
  cases fresh <;> cases covered <;> cases executed <;> cases passed <;> cases confirmed <;> cases defect <;> decide

theorem repair_iff (fresh covered executed passed confirmed defect : Bool) :
    joinedOutcome fresh covered executed passed confirmed defect = "repair" ↔ fresh ∧ covered ∧ executed ∧ (¬passed ∨ defect) := by
  cases fresh <;> cases covered <;> cases executed <;> cases passed <;> cases confirmed <;> cases defect <;> decide

def projectCheck (joined passed zero same isolated : Bool) : Bool :=
  !joined && passed && zero && same && isolated

theorem joined_is_not_project_check (passed zero same isolated : Bool) :
    projectCheck true passed zero same isolated = false := rfl

def resumeJoin (current pending repair failed verified joined fresh submitted sameTree sameSeal : Bool) : String :=
  if submitted then "implement"
  else if !current || !verified then "reread"
  else if pending then (if repair then "repair" else "continue")
  else if failed && fresh && sameSeal then "continue"
  else if !joined || !fresh || !sameTree || !sameSeal then "integrate"
  else "review"

theorem resume_review_iff (c p r f v j g s t a : Bool) :
    resumeJoin c p r f v j g s t a = "review" ↔
      !s && c && v && !p && !f && j && g && t && a := by
  decide +revert

end Verification

def main (models : List String) : IO Unit := do
  let enabled := fun name => models.isEmpty || models.contains name
  if enabled "verification" then
    IO.println "[matchingWork]"
    for mask in [:16] do
      IO.println (Verification.matchingWork (mask.testBit 0) (mask.testBit 1) (mask.testBit 2) (mask.testBit 3))
    IO.println "[verification]"
    for mask in [:16] do
      IO.println (Verification.joinTests (mask.testBit 0) (mask.testBit 1) (mask.testBit 2) (mask.testBit 3))
    IO.println "[projectCheck]"
    for mask in [:32] do
      IO.println (Verification.projectCheck (mask.testBit 0) (mask.testBit 1) (mask.testBit 2) (mask.testBit 3) (mask.testBit 4))
    IO.println "[joined]"
    for mask in [:64] do
      IO.println (Verification.joinedOutcome (mask.testBit 0) (mask.testBit 1) (mask.testBit 2) (mask.testBit 3) (mask.testBit 4) (mask.testBit 5))
    IO.println "[missingReply]"
    for mask in [:4] do
      IO.println (Verification.missingReply (mask.testBit 0) (mask.testBit 1))
    IO.println "[correction]"
    for mask in [:4] do
      IO.println (Verification.correction (mask.testBit 0) (mask.testBit 1))
    IO.println "[unexecuted]"
    for mask in [:16] do
      IO.println (Verification.unexecuted (mask.testBit 0) (mask.testBit 1) (mask.testBit 2) (mask.testBit 3))
    IO.println "[resolution]"
    for mask in [:16] do
      IO.println (Verification.resolve (mask.testBit 0) (mask.testBit 1) (mask.testBit 2) (mask.testBit 3))
  if enabled "convergence" then
    IO.println "[review-order]"
    let mut histories : List (List Nat) := [[]]
    for _ in [:5] do
      for history in histories do
        IO.println (Convergence.ordered history)
      histories := histories.flatMap fun xs => (List.range 5).map fun n => xs ++ [n]
    IO.println "[convergence]"
    for mask in [:4096] do
      let b := Nat.testBit mask
      let prior := if b 3 then Convergence.Base.unrunnable else .fails
      let base := if b 5 then (if b 4 then Convergence.Base.absent else .passes)
                  else if b 4 then .unrunnable else .fails
      let latest := Convergence.eligible base (b 6) (b 7) (b 8) (b 9) (b 10)
      IO.println (Convergence.settles [b 0 && b 1 && b 2, b 1 && b 2, b 2] (latest && b 11 && base == prior))
  if enabled "budget" then
    IO.println "[budget]"
    let actions : List Budget.Decision := [.implement, .reread, .resumeWork, .review, .capture, .repair]
    for used in [:21] do
      for previous in (if used == 0 then [Budget.Decision.done] else actions) do
        for next in actions ++ [.stop, .done] do
          IO.println (Budget.observation used previous next)
  if enabled "usage" then
    IO.println "[usage]"
    for a in [:4] do
      for b in [:4] do
        for c in [:4] do
          let totals := [a, b, c]
          let result := totals.foldl (fun p t => (max p.1 t, p.2 + Launch.newUsage p.1 t)) (0, 0)
          IO.println result.2
  if enabled "session" then
    IO.println "[session]"
    for id in [false, true] do
      for timestamp in [false, true] do
        IO.println (match Session.phase id timestamp with
          | .absent => "none"
          | .started => "unfinished"
          | .finished => "finished")
  if enabled "check" then
    IO.println "[check]"
    for tree in [:3] do
      for stored in [:3] do
        for outcome in [Evidence.Outcome.passed, .failed, .other] do
          for code in [none, some 0, some 1, some (-1)] do
            for isolated in [false, true] do
              let records : List Evidence.Check := [⟨stored, outcome, code, isolated⟩]
              IO.println s!"{Evidence.failed records} {Evidence.certified tree records} {Evidence.unverified records}"

  if enabled "resume" then
    IO.println "[resumeJoin]"
    for mask in [:1024] do
      let b := Nat.testBit mask
      IO.println (Verification.resumeJoin (b 0) (b 1) (b 2) (b 3) (b 4) (b 5) (b 6) (b 7) (b 8) (b 9))
    IO.println "[resume]"
    for mask in [:65536] do
      let b := Nat.testBit mask
      let verdict : Launch.Verdict :=
        if b 14 then (if b 0 then .invalid else .missing)
        else if b 0 then .accepted else .rejected
      let conflict := Launch.conflicts verdict (if b 8 then 1 else 0)
      let step := Launch.next conflict (b 1) (b 2) (b 3) (b 4) (b 5 || b 15) (b 6)
        (b 7) (b 8) (b 9) (b 10) (b 11) (b 12) (b 13)
      IO.println (match step with
        | .implement => "implement"
        | .reread => "reread"
        | .resumeWork => "continue"
        | .inspectTree => if b 10 then "review" else "capture"
        | .repair => "repair"
        | .stop => "stop"
        | .done => "done")
  if enabled "capture" then
    IO.println "[route]"
    for plan in [Capture.Plan.skip, .same, .different, .missing, .invalid, .failed] do
      for mask in [:256] do
        let b := Nat.testBit mask
        let current := b 0 && b 1 && !b 2
        IO.println (match Capture.route plan current (b 3) (b 4) (b 5) (b 6) (b 7) with
          | .done => "done"
          | .review => "review"
          | .capture => "capture"
          | .resumeWork => "continue"
          | .damaged => "invalid-capture"
          | .unfinished => "not-done"
          | .stuck => "capture-failed")
  if enabled "capture" then
    IO.println "[reuse]"
    for mask in [:512] do
      let b := Nat.testBit mask
      IO.println (Evidence.reusable (b 0) (b 1) (b 2) (b 3) (b 4) (b 5) (b 6) (b 7) (b 8))
  if enabled "stack" then
    IO.println "[stack]"
    let graph : List (List Nat) := [[], [0], [1], [0], [1, 3], [2], [3, 1]]
    for published in [none, some 1] do
      for (parents, head) in graph.zipIdx do
        IO.println (match Stack.decideHead 0 published head parents with
          | .done => "done"
          | .uncommitted => "uncommitted"
          | .restack onto => s!"restack {onto}")
  if enabled "restrictions" then
    IO.println "[restrictions]"
    let values : List Restrictions.Field := [.absent, .off, .on, .invalid]
    for a in values do
      for b in values do
        for c in values do
          IO.println (match Restrictions.decode [a, b, c] with
            | none => "invalid"
            | some flags => String.join (flags.map fun (f : Bool) => if f then "1" else "0"))
  if enabled "ci" then
    IO.println "[ci]"
    let buckets : List CI.Bucket := [.pass, .pending, .blocked, .blocked, .blocked, .invalid]
    for a in buckets do
      for b in buckets do
        for c in buckets do
          for ok in [false, true] do
            IO.println (CI.classify [a, b, c] ok)
  if enabled "pull" then
    IO.println "[pull]"
    for mask in [:16] do
      let b := Nat.testBit mask
      let t : Pull.Target := ⟨1, 9⟩
      let observed : Pull.Observation :=
        ⟨⟨if b 3 then 1 else 2, if b 0 then 9 else 10⟩, if b 1 then some t else none, b 2⟩
      IO.println (Pull.matchesTarget t observed)
