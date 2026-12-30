import { existsSync } from "node:fs";
import {
  runnerOf,
  nonEmpty,
  objectOf,
  parseObject,
} from "../../_lib/repository.ts";
import { integrateCopy } from "./verification/join.ts";
import { parallelRun, resumeTree } from "./verification/parallel.ts";
import {
  type Checkout,
  comparisonCopies,
  currentHandoff,
  verify,
} from "./verification/independent.ts";
import {
  baselineOf,
  NO_USAGE,
  spentOf,
  recordedUsageOf,
  sinceBaseline,
  threadUsageOf,
} from "./usage.ts";
import { dirname, join } from "node:path";
import { git, readJson, treeHash, treeMatches } from "../../_lib/gate.ts";
import { sessionReplyOf } from "./child/session.ts";
import {
  appliedImplementation,
  type ChildCall,
  implementStateOf,
  pendingImplementation,
  type ResumedRound,
  lastOf,
  notPrepared,
  type Prepared,
  type WorktreeCall,
  writeLaunch,
} from "./launch/state.ts";
import { fetchSubmodules, installDependencies } from "./launch/setup.ts";
import {
  chosenProviderOf,
  type Provider,
  providerOf,
} from "./child/provider.ts";
import { notDoneOf, worktreeStateOf } from "./launch/commit.ts";
import {
  type Problem,
  type Result,
  recoverWith,
  resumeWith,
  stopped,
  failedCheckStep,
} from "./launch/recovery.ts";
import {
  available,
  implementationBlock,
  preflight,
} from "./launch/preflight.ts";
import {
  type Report as WorkReport,
  promptFor,
  reportOf,
  resumePrompt,
} from "./prompts.ts";
import { checkCommandOf, checkFailure, failedCheckOf } from "./check.ts";
import { reviewedAt } from "./review/decisions.ts";
import { agreedTextOf, issueChange } from "./launch/context.ts";
import {
  type ImplementChild,
  providers,
  runChild,
  reportingRun,
  resumeImplementing,
  verificationTurn,
} from "./child/run.ts";

const alreadyImplemented = (worktree: string): string =>
  `The implementing session of ${worktree} has finished.`;

export function workReply(reply: Record<string, unknown>) {
  const report = reportOf(reply.structured_output) ?? reportOf(reply.result);
  return report
    ? { reply: report.outside, report }
    : { reply: typeof reply.result === "string" ? reply.result : "" };
}

export const shownOf = (
  provider: Provider,
  reply: Record<string, unknown>,
  work: { reply: string; report?: WorkReport },
) => ({
  result: work.report ? work.reply : reply.result,
  ...(work.report && { report: work.report }),
  ...spentOf(provider, reply),
  duration_ms: reply.duration_ms,
});

export async function completeTurn(
  prepared: Prepared,
  call: ChildCall,
  action: "implement" | "integrate" | ResumedRound["action"],
  session: unknown,
  checkout?: Checkout,
) {
  const { gate, launch } = prepared;
  const conflict = await integrateCopy(
    prepared,
    session,
    verificationTurn(prepared, call),
    () => issueChange(launch, gate.root),
    action,
    checkout,
  );
  if (conflict) return conflict;
  const { stored } = prepared;
  const tree = objectOf(stored.integration)?.tree;
  if (!nonEmpty(tree))
    return {
      reason: "tree-changed",
      detail: "Missing joined tree.",
    } satisfies Problem;
  const previous = failedCheckOf(stored);
  if (previous?.joined)
    return {
      tree,
      problem: failedCheckStep(
        gate.root,
        previous.evidence(),
        action !== "continue",
      ),
    };
  if (previous && !checkCommandOf(gate.root, launch.required_scripts))
    return { tree, problem: checkFailure(gate.root, previous) };
  const state = worktreeStateOf(gate.root, stored, launch);
  if (!state.done && state.restackOnto) {
    const drift = issueChange(launch, gate.root);
    if (drift) return drift;
  }
  const empty = !state.done && !state.dirty && !state.restackOnto;
  return {
    tree,
    problem: empty ? notDoneOf(gate.root, state, action !== "continue") : null,
  };
}

const restorable = (
  { gate: { root }, launch, stored }: Prepared,
  current: string,
  { tree, base } = appliedImplementation(stored),
) => {
  if (tree && base === launch.base) return current === tree;
  const clean = git(["rev-parse", launch.base + "^{tree}"], root);
  if (!tree) return current === (tree ?? clean);
  if (!nonEmpty(tree) || !nonEmpty(base)) return false;
  if (current === clean) return true;
  const changes = (from: string, to: string) =>
    git(
      [
        "diff",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "--ignore-submodules=none",
        "-z",
        from,
        to,
        "--",
      ],
      root,
    );
  const expected = changes(base, tree);
  return expected !== null && changes(launch.base, current) === expected;
};

const restoreImplementation = (prepared: Prepared, tree: string) => {
  const { root } = prepared.gate;
  const current = treeHash(root);
  return (
    current &&
    (current === tree ||
      (restorable(prepared, current) &&
        applyImplementation(root, current, tree)))
  );
};

const applyImplementation = (root: string, current: string, tree: string) => {
  const patch = git(["diff", "--binary", "--no-renames", current, tree], root);
  return (
    !!patch &&
    git(["apply", "-"], root, process.env, patch + "\n") !== null &&
    treeMatches(root, tree)
  );
};

export const implement = async (given: WorktreeCall): Promise<Result> => {
  const { worktree, fresh } = given;
  const prepared = reviewedAt(worktree);
  const stop = (problem: Problem, extra?: Record<string, unknown>) =>
    stopped("implement", problem, {
      ...(prepared && { parallel_runs: prepared.stored.parallel_runs ?? null }),
      ...extra,
    });
  if (prepared === null) return stop(notPrepared(worktree));
  const { gate, launchPath, launch } = prepared;
  let { stored } = prepared;
  const provider = fresh
    ? chosenProviderOf(given.provider)
    : providerOf(given, stored);
  if (typeof provider !== "string") return stop(provider);
  const call: ChildCall = { ...given, provider };
  const { phase, session } = implementStateOf(stored);
  if (phase === "finished" && !fresh)
    return stop({
      reason: "already-implemented",
      next: recoverWith(worktree, "fresh", "reset-approved"),
      detail: alreadyImplemented(worktree),
    });
  const issueText = agreedTextOf(launch, worktree, "start");
  if ("reason" in issueText) return stop(issueText);

  if (given.resumePartial && (!objectOf(stored.implement)?.dir || fresh))
    return stop({
      reason: "confirmation-mismatch",
      detail: "No matching interrupted implementation.",
    });
  if (objectOf(stored.verification)?.base !== launch.base)
    return stop({
      reason: "verification-failed",
      detail: "Agreement not confirmed for the new base.",
    });
  const runner = runnerOf(worktree, launch.base);
  if (runner && !available("executable", runner.file))
    return stop({
      reason: "check-environment",
      detail: "launcher: executable " + runner.file,
      next: resumeWith(worktree, "executable-path"),
    });
  if (fresh) {
    if (!currentHandoff(prepared))
      return stop({
        reason: "verification-failed",
        detail: "Stale implementation handoff.",
      });
    const current = treeHash(gate.root);
    const applied = appliedImplementation(stored);
    if (!current || !restorable(prepared, current, applied))
      return stop({
        reason: "verification-failed",
        detail: "Cannot restore implementation over external changes.",
      });
    const {
      recorded_runs,
      publication,
      agreement_generation,
      verification,
      invalidated_verification_dirs,
      invalidated_work,
      thread_usage,
    } = stored;
    writeLaunch(
      join(gate.dir, "before-fresh-" + crypto.randomUUID() + ".json"),
      stored,
    );
    stored = prepared.stored = {
      ...launch,
      provider,
      recorded_runs,
      publication,
      agreement_generation,
      verification,
      invalidated_verification_dirs,
      invalidated_work,
      thread_usage,
      previous_implementation: applied.tree,
      previous_implementation_base: applied.base,
    };
    writeLaunch(launchPath, stored);
  }
  const prior = lastOf(stored, "parallel_runs");
  const earlierWork = objectOf(stored.implement);
  const directory = nonEmpty(earlierWork?.dir)
    ? earlierWork.dir
    : join(gate.dir, "implementation-" + crypto.randomUUID());
  if (
    earlierWork?.dir &&
    (dirname(directory) !== gate.dir ||
      !existsSync(directory) ||
      git(["rev-parse", "--show-toplevel"], directory) !== directory)
  )
    return stop({
      reason: "verification-failed",
      detail: "Cannot resume the saved implementation directory.",
    });
  if (!existsSync(directory)) {
    if (
      git(["worktree", "add", "--detach", directory, launch.base], worktree) ===
      null
    )
      return stop({
        reason: "child-failed",
        detail: "Cannot isolate implementation.",
      });
    const submodule = fetchSubmodules(directory);
    if (submodule)
      return stop({ reason: "submodule-failed", detail: submodule });
    const install = installDependencies(directory);
    if (install) return stop({ reason: "install-failed", detail: install });
  }
  const confirmed = resumeTree(prepared, directory, given.resumePartial);
  if (typeof confirmed === "object") return stop(confirmed);
  const attempt = parallelRun(prepared, directory, confirmed);
  const answered = (reply: Record<string, unknown>) =>
    nonEmpty(reply.result) || !!reportOf(reply.structured_output);
  const { saved, matches } = pendingImplementation(prepared);
  if (saved && (!nonEmpty(saved.session_id) || !answered(saved)))
    return stop({
      reason: "child-failed",
      detail: "Missing saved implementation completion answer.",
      next: recoverWith(worktree, "fresh", "reset-approved"),
    });
  if (!attempt.start())
    return stop({
      reason: "verification-failed",
      detail: "Stale implementation handoff.",
    });
  const worker = { ...call, worktree: directory };
  const saveWork = (record: Record<string, unknown>, pending?: unknown) => {
    const current = currentHandoff(prepared);
    if (!current) return false;
    Object.assign(stored, current, {
      provider,
      implement: record,
      pending_implementation: pending,
    });
    writeLaunch(launchPath, stored);
    return true;
  };

  const startNew = async (): Promise<ImplementChild | string> => {
    const started = {
      issue_digest: launch.issue_digest,
      agreement_generation: stored.agreement_generation,
      started_at: new Date().toISOString(),
    };
    const sessionId = providers[provider].newSession?.();
    const recordSession = (id?: string) =>
      saveWork({
        ...started,
        session_id: id,
        dir: directory,
        base: launch.base,
      });
    if (!recordSession(sessionId)) return "Stale implementation handoff.";
    const onSession = (id: string) => {
      if (!recordSession(id)) throw Error("Stale implementation handoff.");
    };
    const prompt =
      promptFor(launch.issue, launch.repository, issueText) +
      "\n" +
      preflight("implement", launch);
    const outcome = await runChild(
      provider,
      {
        ...reportingRun(worker),
        prompt,
        sessionId,
        onSession: sessionId === undefined ? onSession : undefined,
      },
      launchPath,
      { action: "implement", round: 1 },
    );
    return {
      outcome,
      resumed: false,
      baseline: NO_USAGE,
    };
  };
  const resume = async (id: string): Promise<ImplementChild | string> => {
    const prompt =
      resumePrompt(launch.issue, launch.repository, issueText, launch.base) +
      "\n" +
      preflight("implement", launch, objectOf(prior?.implementation));
    const baseline = baselineOf(stored, id);
    const outcome = await resumeImplementing(worker, prompt, id, launchPath, {
      action: "implement",
      round: 1,
    });
    return outcome.sessionLost
      ? startNew()
      : {
          outcome,
          resumed: true,
          baseline,
        };
  };
  let blocked: Problem | undefined;
  let termination = "child-failed";
  let workerMs = 0;
  const complete = async () => {
    if (saved && matches) {
      termination = "reused";
      return {
        resumed: true,
        reply: saved,
        work: workReply(saved),
      };
    }
    const started = Date.now();
    const child =
      phase === "unfinished" && !fresh
        ? await resume(session)
        : await startNew();
    workerMs = Date.now() - started;
    if (typeof child === "string") return child;
    termination = child.outcome.failure?.reason ?? "invalid-response";
    const replied = sessionReplyOf(child.outcome);
    if (typeof replied === "string") return replied;
    if (!answered(replied))
      return "Missing implementation session or completion answer.";
    for (const value of [replied.structured_output, replied.result]) {
      const outside = (
        typeof value === "string" ? parseObject(value) : objectOf(value)
      )?.outside;
      const condition = implementationBlock(outside);
      if (!condition) continue;
      blocked = {
        reason: "check-environment",
        detail: "implementation: " + condition,
        condition,
        next: resumeWith(worktree, "implementation-environment"),
      };
      return blocked.detail;
    }
    const reply = sinceBaseline(provider, replied, child.baseline);
    const work = workReply(reply);
    const tree = treeHash(directory);
    if (
      !tree ||
      !saveWork(
        {
          dir: directory,
          base: launch.base,
          session_id: reply.session_id,
          tree,
          partial: earlierWork?.partial,
          issue_digest: launch.issue_digest,
          agreement_generation: stored.agreement_generation,
          ...work,
          ...recordedUsageOf(provider, reply),
          at: new Date().toISOString(),
        },
        reply,
      )
    )
      return "Stale implementation or unreadable tree.";
    return { resumed: child.resumed, reply, work };
  };
  using copies = comparisonCopies(gate, launch.base);
  const ask = verificationTurn(prepared, call, objectOf(prior?.verification));
  let partial: string | null = null;
  const [child, verification] = await Promise.all([
    complete().then((result) => {
      if (typeof result === "string") {
        partial = treeHash(directory);
        attempt.implemented(
          blocked?.reason ?? termination,
          workerMs,
          result,
          partial,
          blocked?.condition,
        );
      } else
        attempt.implemented(
          termination === "reused" ? termination : "submitted",
          workerMs,
        );
      return result;
    }),
    verify(prepared, issueText.body, attempt.track(ask), copies.checkout).then(
      (problem) => {
        attempt.verified(problem);
        return problem;
      },
    ),
  ]);
  if (!currentHandoff(prepared))
    return stop(
      verification ??
        (typeof child === "string"
          ? { reason: "child-failed", detail: child }
          : {
              reason: "verification-failed",
              detail: "Stale implementation handoff.",
            }),
    );
  if (blocked)
    return stop(issueChange(launch, worktree) ?? verification ?? blocked);
  const submitted = treeHash(directory);
  const expected =
    typeof child === "string" ? partial : objectOf(stored.implement)?.tree;
  if (submitted !== expected) {
    if (typeof child === "string" && verification)
      return stop(issueChange(launch, worktree) ?? verification);
    return stop({
      reason: "verification-failed",
      detail: "Submitted implementation changed in " + directory,
    });
  }
  if (!stored.delivered_implementation) {
    if (!submitted || !restoreImplementation(prepared, submitted))
      return stop({
        reason: "verification-failed",
        detail: "Cannot restore implementation from " + directory,
      });
    if (typeof child === "string")
      saveWork({ ...objectOf(stored.implement), partial: submitted });
    else {
      stored.delivered_implementation = submitted;
      writeLaunch(launchPath, stored);
    }
  }
  if (verification || typeof child === "string") {
    const drift = issueChange(launch, worktree);
    if (drift) return stop(drift);
  }
  if (verification) return stop(verification);
  if (typeof child === "string")
    return stop({ reason: "child-failed", detail: child });
  const { reply } = child;
  const result = await completeTurn(
    prepared,
    call,
    "implement",
    reply.session_id,
    copies.checkout,
  );
  if ("reason" in result) return stop(result);
  const { problem: unsettled, tree } = result;
  if (!currentHandoff(prepared))
    return stop({
      reason: "verification-failed",
      detail: "Handoff changed during implementation checks.",
    });
  writeLaunch(launchPath, {
    ...stored,
    ...(child.work.report?.capture_required && { capture_required: true }),
    ...threadUsageOf(readJson(launchPath)),
    pending_implementation: undefined,
    delivered_implementation: undefined,
    previous_implementation: undefined,
    previous_implementation_base: undefined,
  });
  const shown = {
    session_id: reply.session_id,
    tree,
    ...shownOf(provider, reply, child.work),
    ...(child.resumed ? { resumed: true } : {}),
  };
  if (unsettled !== null) return stop(unsettled, shown);
  return { action: "implement", ok: true, ...shown };
};
