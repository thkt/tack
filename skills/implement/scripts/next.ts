import { pendingVerification } from "./verification.ts";
import { treeHash } from "../../_lib/gate_record.ts";
import {
  notPrepared,
  matchingIntegration,
  finishedSessionOf,
  type DesignInspection,
  agreedIssueOf,
  type WorktreeState,
  implementStateOf,
  type Launch,
  lastOf,
  listOf,
  nonEmpty,
  objectOf,
  type Prepared,
  type Problem,
  SIDES,
  guide,
  recoverWith,
  resumeWith,
  retryRead,
  worktreeStateOf,
} from "./launch-state.ts";
import { candidates } from "./improvements.ts";
import { type IssueText } from "./prompts.ts";
import {
  checkFailure,
  checkCommandOf,
  checkRecordProblem,
  failedCheckOf,
  passedCheckFor,
} from "./check.ts";
import { captureStateOf } from "./capture.ts";
import { citedTextOf, investigationsOf } from "../../_lib/issue.ts";
import {
  type EffectiveReview,
  reviewHistory,
  agreementPeriod,
  groupOf,
  needsReview,
  decisionProblem,
  effective,
  findingKey,
  pendingProblem,
  reviewRoute,
} from "./decisions.ts";

export type StepAction =
  | "integrate"
  | "implement"
  | "reread"
  | "repair"
  | "review"
  | "continue"
  | "capture";

export const agreedTextOf = (
  launch: Launch,
  worktree: string,
  purpose?: "start" | "inspect" | DesignInspection,
): IssueText | Problem => {
  const agreed = agreedIssueOf(launch, worktree, purpose);
  if (!("found" in agreed)) return agreed;
  const { title, body, comments } = agreed.found;
  if (typeof body !== "string")
    return {
      reason: "issue-unreadable",
      next: retryRead,
      detail: "Missing Issue body.",
    };
  if (purpose !== "start") return { title, body };
  if (!Array.isArray(comments))
    return {
      reason: "issue-unreadable",
      next: retryRead,
      detail: "Missing Issue comments.",
    };
  try {
    return {
      title,
      body,
      investigations: investigationsOf(title, body, comments),
    };
  } catch (error) {
    return {
      reason: "issue-unreadable",
      next: retryRead,
      detail: String(error),
    };
  }
};

export const issueChange = (
  launch: Launch,
  worktree: string,
  purpose?: "inspect" | DesignInspection,
): Problem | null => {
  const agreed = agreedTextOf(launch, worktree, purpose);
  return "reason" in agreed ? agreed : null;
};

type Verdict = "accepted" | "rejected";

const verdictOf = (rejected: boolean): Verdict =>
  rejected ? "rejected" : "accepted";

export const separateReviewer = (
  id: unknown,
  implemented: unknown,
  self: unknown,
) => nonEmpty(id) && id !== implemented && id !== self;

export const repairAnswering = (
  stored: Record<string, unknown>,
  reviewRound: unknown,
): Record<string, unknown> | null => {
  const last = lastOf(stored, "repairs");
  return last !== null && last.review_round === reviewRound ? last : null;
};

export type ResumedRound =
  | { action: "repair"; reviewRound: unknown; targets: unknown[] }
  | { action: "reread" }
  | { action: "continue"; failed?: Record<string, unknown> };

export const pendingWork = ({ stored, launch }: Prepared, reread = false) => {
  const legacy = reread && objectOf(stored.pending_reread);
  const pending = legacy || objectOf(stored.pending_turn);
  const round = legacy ? { action: "reread" } : objectOf(pending?.round);
  const reply = objectOf(pending?.reply);
  if (
    !pending ||
    !round ||
    !stored.verification ||
    pending.base !== launch.base ||
    pending.issue_digest !== launch.issue_digest ||
    pending.agreement_generation !== stored.agreement_generation ||
    pending.implemented !== objectOf(stored.implement)?.session_id ||
    !reply ||
    !nonEmpty(reply.session_id)
  )
    return null;
  return { round, reply, before: pending.before };
};

export const pendingRound = (prepared: Prepared) => {
  const round = pendingWork(prepared)?.round;
  return round?.action === "repair" || round?.action === "continue"
    ? (round as ResumedRound)
    : null;
};

export const readDigestOf = (stored: Record<string, unknown>): unknown => {
  if (pendingVerification(stored)) return undefined;
  const rereads = listOf(stored, "rereads");
  if (lastOf(stored, "agreement_changes")?.rereads === rereads.length)
    return null;
  const read = lastOf(stored, "rereads") ?? objectOf(stored.implement);
  return read?.agreement_generation === stored.agreement_generation
    ? read?.issue_digest
    : undefined;
};

interface Stop extends Problem {
  kind: "stop";
}
export type Next =
  { kind: "call"; action: StepAction } | { kind: "done" } | Stop;

interface CurrentReview extends Record<string, unknown>, EffectiveReview {}

export const currentReviewOf = (
  stored: Record<string, unknown>,
): CurrentReview | null => {
  const last = objectOf(reviewHistory(stored).at(-1));
  return last !== null && Array.isArray(last.required)
    ? { ...last, ...effective(last) }
    : null;
};

const reopenedAgain = (entry: unknown): boolean => {
  return listOf(objectOf(entry) ?? {}, "reopened").length > 0;
};

type Counterexample = {
  line: string;
  key: string;
  base: "fails" | "unrunnable";
};

const counterexamplesOf = (
  required: Record<string, unknown>[],
  waived: Set<unknown>,
) => {
  const found: Counterexample[] = [];
  for (const entry of required) {
    if (waived.has(entry.key) || entry.basis !== "quoted") continue;
    if (typeof entry.quote !== "string" || entry.quote.trim() === "") continue;
    if (objectOf(entry.proof)?.kind !== "test") continue;
    const base = objectOf(entry.base)?.verdict;
    if (base !== "fails" && base !== "unrunnable") continue;
    if (objectOf(entry.current)?.verdict !== "fails") continue;
    const line = citedTextOf(entry.quote);
    found.push({ line, key: String(entry.key), base });
  }
  return found;
};

const settlingStop = (worktree: string, reviews: unknown[]): Next | null => {
  const records = reviews.map(objectOf);
  const digest = records.at(-1)?.issue_digest;
  if (typeof digest !== "string" || digest === "") return null;
  const matching = agreementPeriod(records, digest);
  const waived = new Set(
    matching.flatMap((record) => [...effective(record).waived.keys()]),
  );
  const origins = new Map<string, string>();
  const eligible = new Map<string, Counterexample>();
  const identities = new Map<string, string>();
  const priorGroups = new Set<string>();
  const groups = new Map<string, Map<string, string>>();
  for (const record of matching) {
    if (record === matching.at(-1)) {
      for (const hit of representatives())
        priorGroups.add(
          JSON.stringify([hit.base, hit.line, origins.get(hit.key)]),
        );
    }
    const active = effective(record);
    const identity = groupOf(record);
    for (const side of SIDES) {
      const review = objectOf(record[side]) ?? {};
      listOf(review, "treatments").forEach((value, i) => {
        const check = objectOf(value);
        if (objectOf(check?.current)?.verdict === "fails")
          origins.getOrInsert(
            findingKey(Number(record.round), side, i),
            String(record.round),
          );
      });
    }
    for (const item of [...active.required, ...active.pending]) {
      const key = String(item.key);
      identities.set(key, String(identity(key)));
      if (!reopenedAgain(item)) origins.getOrInsert(key, String(record.round));
    }
    for (const hit of counterexamplesOf(active.repairable, waived)) {
      if (!origins.has(hit.key) || eligible.has(hit.key)) continue;
      eligible.set(hit.key, hit);
    }
  }
  function representatives() {
    const firstByGroup = new Map<string, Counterexample>();
    for (const hit of eligible.values()) {
      const id = identities.get(hit.key)!;
      const earlier = firstByGroup.get(id);
      if (
        !earlier ||
        Number(origins.get(hit.key)) < Number(origins.get(earlier.key))
      )
        firstByGroup.set(id, hit);
    }
    return firstByGroup.values();
  }
  const latest = new Map<string, Counterexample>();
  for (const hit of representatives()) {
    if (
      !priorGroups.has(
        JSON.stringify([hit.base, hit.line, origins.get(hit.key)]),
      )
    )
      latest.set(hit.base + ":" + hit.line, hit);
    groups
      .getOrInsertComputed(
        hit.base + ":" + hit.line,
        () => new Map<string, string>(),
      )
      .getOrInsert(origins.get(hit.key)!, hit.key);
  }
  for (const [key, { line, base }] of latest) {
    const hits = [...groups.get(key)!]
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([round, key]) => `round ${round} (${key})`);
    if (hits.length >= 3) {
      const outcome =
        base === "fails" ? "fails" : "fails on the current tree but cannot run";
      const detail = `${hits.length} review rounds reported a new required finding that quotes the specification line ${JSON.stringify(line)} with a test proof that ${outcome} on the base commit: ${hits.join(", ")}.`;
      const instruction =
        "仕様行・巡・key と required を示す。要求や範囲を変えるなら /scoping → start から合意を確認して再開。";
      const next =
        base === "fails"
          ? guide("ask", instruction)
          : recoverWith(
              worktree,
              "repair",
              instruction +
                "比較元では実行不能。同じ要求での続行を人が選んだ場合だけ一度修正する。",
            );
      return { kind: "stop", reason: "not-settling", detail, next };
    }
  }
  return null;
};

const clarify = guide(
  "ask",
  "required を示し、要求・範囲・権限を /scoping で本文に反映して start から合意を確認して再開。引用のない証明付き指摘が残れば引き取りか再実装を人が決める。",
);

export const convergenceStop = (
  worktree: string,
  stored: Record<string, unknown>,
  current: { required: unknown[] },
): Next | null => {
  const reviews = reviewHistory(stored);
  const period = agreementPeriod(
    reviews,
    objectOf(reviews.at(-1))?.issue_digest,
  );
  const before = period.at(-2);
  const attempts = new Map<unknown, number>();
  const repairsByRound = Map.groupBy(
    listOf(stored, "repairs").map(objectOf),
    (repair) => repair?.review_round,
  );
  const delivered = new Set<unknown>();
  for (const record of period.slice(0, -1)) {
    const active = effective(record);
    const unresolved = new Set(
      [...active.required, ...active.pending].map((item) => item.key),
    );
    for (const key of attempts.keys())
      if (!unresolved.has(key)) attempts.delete(key);
    const sent = repairsByRound.get(record.round) ?? [];
    for (const { key } of active.repairable) {
      if (
        !sent.some(
          (repair) =>
            repair &&
            (repair.targets === undefined ||
              listOf(repair, "targets").includes(key)),
        )
      )
        continue;
      attempts.set(key, (attempts.get(key) ?? 0) + 1);
      if (record === before) delivered.add(key);
    }
  }
  const candidates = period.length
    ? effective(period.at(-1)!).repairable
    : current.required.map((value) => objectOf(value) ?? {});
  const unchanged =
    before && repairAnswering(stored, before.round)?.changed === false;
  const kept = candidates
    .filter((item) => delivered.has(item.key) && reopenedAgain(item))
    .map((item) => String(item.key));
  if (unchanged && kept.length) {
    const detail = `The repair after review round ${String(before.round)} changed nothing, and the next review kept ${kept.join(", ")} open.`;
    return { kind: "stop", reason: "disagreement", next: clarify, detail };
  }
  if (reviews.length < 3) return null;
  const stuck = candidates.filter((item) => (attempts.get(item.key) ?? 0) >= 2);
  if (stuck.length > 0) {
    const detail =
      stuck.map((item) => item.key).join(", ") +
      " remained unresolved after two repair rounds.";
    return { kind: "stop", reason: "not-converging", next: clarify, detail };
  }
  return settlingStop(worktree, reviews);
};

const reviewOrContinue = (
  worktree: string,
  prepared: Prepared,
  tree: string | null,
  state: WorktreeState,
  capture?: ReturnType<typeof captureStateOf>,
): Next => {
  const last = lastOf(prepared.stored, "continues");
  if (!state.done) {
    if (state.unreadable)
      return { kind: "stop", reason: "not-done", detail: state.detail };
    if (last?.done === false && last.tree === tree) {
      const detail = `continue round ${String(last.round)} ended with the change still not committed onto its target commit, and the working tree has not changed since.`;
      return {
        kind: "stop",
        reason: "not-done",
        detail,
        next: recoverWith(
          worktree,
          "continue",
          "変更が進まない。再試行を人が選んだ場合だけ続行する。",
        ),
      };
    }
    return { kind: "call", action: "continue" };
  }
  const plan =
    capture ?? (tree === null ? null : captureStateOf(prepared, tree));
  if (plan?.decision !== "execute") return { kind: "call", action: "review" };
  const { failed } = plan;
  if (failed === null) return { kind: "call", action: "capture" };
  if (last?.capture === failed.n) {
    const detail = `Capture ${String(failed.n)} failed on the working tree ${String(failed.tree)}, and the implementing session changed nothing after it. See last_capture.log_tail in the summary.`;
    return {
      kind: "stop",
      reason: "capture-failed",
      next: recoverWith(
        worktree,
        "capture",
        "修正が進まない。last_capture.log_tail を人に示し、原因解消後に撮り直す。",
      ),
      detail,
    };
  }
  return { kind: "call", action: "continue" };
};

export const reviewOrderProblem = ({
  reviews,
}: Record<string, unknown>): Problem | null => {
  if (reviews === undefined) return null;
  if (
    Array.isArray(reviews) &&
    reviews.every((record, index) => objectOf(record)?.round === index + 1)
  )
    return null;
  return {
    reason: "review-inconsistent",
    detail:
      "Review rounds must be numbered consecutively from 1. Inspect launch.json before resuming.",
  };
};

export const recordProblem = (
  worktree: string,
  stored: Record<string, unknown>,
): Problem | null => {
  const problem =
    reviewOrderProblem(stored) ?? decisionProblem(worktree, stored);
  if (problem) return problem;
  const current = lastOf(stored, "reviews");
  if (current && !Array.isArray(current.required))
    return {
      reason: "review-inconsistent",
      detail: "The last review lacks a required array.",
    };
  if (
    current &&
    !current.evidence &&
    Array.isArray(current.required) &&
    Object.hasOwn(current, "verdict") &&
    current.verdict !== verdictOf(current.required.length > 0)
  ) {
    const detail =
      current.verdict === "accepted" || current.verdict === "rejected"
        ? `The last review says ${current.verdict} but records ${current.required.length} required findings. Inspect launch.json before resuming.`
        : "The last review verdict must be accepted or rejected. Inspect launch.json before resuming.";
    return { reason: "review-inconsistent", detail };
  }
  return checkRecordProblem(stored);
};

export const nextOf = (
  worktree: string,
  prepared: Prepared | null,
  running = false,
  inspect: boolean | DesignInspection = !running,
): Next => {
  if (prepared === null) return { kind: "stop", ...notPrepared(worktree) };
  const { gate, stored, launch } = prepared;
  const problem = recordProblem(gate.root, stored);
  if (problem) return { kind: "stop", ...problem };
  if (implementStateOf(stored) !== "finished")
    return { kind: "call", action: "implement" };
  if (readDigestOf(stored) !== launch.issue_digest)
    return { kind: "call", action: "reread" };
  const disputed = objectOf(objectOf(stored.trial)?.pending);
  if (disputed) return { kind: "stop", ...pendingProblem([disputed])! };
  if (stored.trial) return { kind: "call", action: "repair" };
  const turn = pendingRound(prepared);
  if (turn) return { kind: "call", action: turn.action };
  const current = currentReviewOf(stored);
  const repairing = !!repairAnswering(stored, current?.round);
  const failed = failedCheckOf(stored);
  if (failed !== null) {
    if (
      running &&
      (failed.timed_out ||
        failed.action === "continue" ||
        (!failed.joined && checkCommandOf(worktree) === null))
    ) {
      return { kind: "stop", ...checkFailure(worktree, failed) };
    }
    return { kind: "call", action: "continue" };
  }
  const tree = treeHash(gate.root);
  const state = stored.verification
    ? worktreeStateOf(worktree, stored, launch)
    : undefined;
  const nextReview = (capture?: ReturnType<typeof captureStateOf>) =>
    reviewOrContinue(
      worktree,
      prepared,
      tree,
      state ?? worktreeStateOf(worktree, stored, launch),
      capture,
    );
  if (state?.done) {
    const receipt = matchingIntegration(
      stored.integration,
      stored,
      finishedSessionOf(stored),
    );
    if (
      !receipt ||
      receipt.tree !== tree ||
      receipt.passed !== true ||
      !nonEmpty(receipt.evidence)
    )
      return { kind: "call", action: "integrate" };
  }
  const pending =
    current?.issue_digest === launch.issue_digest
      ? pendingProblem(current.pending)
      : null;
  const treeChanged = !!pending && tree !== null && tree !== current?.tree;
  const route = reviewRoute(
    needsReview(current),
    !!pending,
    !!current?.repairable.length,
    treeChanged ||
      repairing ||
      (!!current?.unverified.length && !current.repairable.length),
    !!candidates(stored, current).length,
  );
  if (route === "refresh" && pending) {
    const refresh = nextReview();
    return !repairing &&
      refresh.kind === "call" &&
      refresh.action === "continue"
      ? { kind: "stop", ...pending }
      : refresh;
  }
  if (route === "stop" && pending) return { kind: "stop", ...pending };
  if (
    !current ||
    tree === null ||
    tree !== current.tree ||
    current.issue_digest !== launch.issue_digest ||
    current.agreement_generation !== stored.agreement_generation ||
    repairAnswering(stored, current.round) !== null
  ) {
    return nextReview();
  }
  if (route === "repair")
    return (
      (current.repairable.length
        ? convergenceStop(worktree, stored, current)
        : null) ?? { kind: "call", action: "repair" }
    );

  const independentId = objectOf(current.independent)?.session_id;
  if (
    route === "review" ||
    (independentId !== undefined &&
      !separateReviewer(
        independentId,
        finishedSessionOf(stored),
        objectOf(current.self)?.session_id,
      ))
  )
    return nextReview();
  const capture = captureStateOf(prepared, tree);
  if (!running && capture.decision === "execute" && capture.invalid)
    return {
      kind: "stop",
      reason: "invalid-capture",
      next: resumeWith(
        worktree,
        "媒体を確認し、原因解消後に撮り直して再レビューする。",
      ),
      detail: capture.invalid,
    };
  if (
    capture.decision === "execute" ||
    (capture.decision === "reused" && capture.passed.n !== current.capture)
  )
    return nextReview(capture);
  const changed = issueChange(
    launch,
    worktree,
    typeof inspect === "object" ? inspect : inspect ? "inspect" : undefined,
  );
  if (changed) return { kind: "stop", ...changed };
  if (launch.check_required && !checkEvidenceOf(stored).review_check) {
    return {
      kind: "stop",
      reason: "check-unverified",
      detail: "No passing local check for the reviewed tree.",
    };
  }
  return { kind: "done" };
};

export const checkEvidenceOf = (stored: Record<string, unknown>) => {
  const tree = currentReviewOf(stored)?.tree;
  const check = lastOf(stored, "checks");
  return {
    last_check: check,
    last_capture: lastOf(stored, "captures"),
    review_check: passedCheckFor(check, tree) ? "passed" : null,
  };
};
