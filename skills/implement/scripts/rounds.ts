/// <reference types="node" />
import { retrySnapshot, stableRecords } from "./retry.ts";
import { stageTimingOf } from "./stage-timing.ts";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { correctionPrompt, prepareEvaluation } from "./evaluation.ts";
import {
  closeSync,
  fstatSync,
  openSync,
  readSync,
  unlinkSync,
  mkdtempSync,
  appendFileSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { checkDetailsOf, runnerOf } from "../../_lib/repository.ts";
import { integrateCopy } from "./integration.ts";
import { compareTests } from "./compare-tests.ts";
import { parallelFields, parallelRun, resumeTree } from "./parallel.ts";
import {
  type Ask,
  currentHandoff,
  reviewTree,
  pendingVerification,
  reservedTests,
  verify,
} from "./verification.ts";
import { randomUUID } from "node:crypto";
import {
  type Phase,
  recordUsage,
  reviewTotalReader,
  usageOf,
  warningOf,
} from "./usage.ts";
import { dirname, join } from "node:path";
import {
  git,
  LAUNCH_FILE,
  readJson,
  treeHash,
} from "../../_lib/gate_record.ts";
import { agyConversationLost, agyReplyOf, runAgyOnce } from "./agy-child.ts";
import {
  type ChildOutcome,
  type ChildRun,
  GIVE_REPLY,
  runClaudeOnce,
} from "./claude-child.ts";
import {
  addUsage,
  codexMessage,
  codexReplyOf,
  countOf,
  eventsOf,
  maxUsage,
  NO_ROLLOUT,
  NO_USAGE,
  runCodexOnce,
  type Usage,
  usageSince,
} from "./codex-child.ts";
import {
  matchingIntegration,
  finishedSessionOf,
  type Side,
  placeJson,
  sha256,
  appliedImplementation,
  fetchSubmodules,
  installDependencies,
  type DesignInspection,
  agreedIssueOf,
  ASSESSED,
  type ChildCall,
  chosenProviderOf,
  commitAll,
  commitOntoOf,
  implementedAt,
  gateAt,
  type WorktreeState,
  holding,
  implementStateOf,
  type Launch,
  isProvider,
  lastOf,
  listOf,
  nonEmpty,
  notDoneOf,
  notPrepared,
  objectOf,
  oneLine,
  outputOf,
  parseObject,
  type Prepared,
  preparedAt,
  type Problem,
  type Provider,
  providerOf,
  recordedProviderOf,
  type Result,
  runQuiet,
  SIDES,
  guide,
  recoverWith,
  resumeWith,
  retryRead,
  retryCommit,
  stopped,
  uncommittedOf,
  type WorktreeCall,
  worktreeStateOf,
  writeLaunch,
} from "./launch-state.ts";
import {
  approved,
  attempted,
  applyTrial,
  candidates,
  disagreement,
  trialRoute,
  sealedTrial,
  touchesTargets,
  type Trial,
} from "./improvements.ts";
import { conditionOf, preflight } from "./preflight.ts";
import {
  reportSchema,
  legacyReportOf,
  type Report as WorkReport,
  optionalRepairPrompt,
  trialPrompt,
  trialSchema,
  publicationSchema,
  publicationPrompt,
  evaluationPrompt,
  evaluationSchema,
  capturedParagraph,
  captureFailedPrompt,
  continuePrompt,
  type IssueText,
  notAcceptedPrompt,
  checkFailedPrompt,
  commitMessageOf,
  promptFor,
  repairPrompt,
  reportOf,
  rereadPrompt,
  resumePrompt,
  REVIEW_TOOLS,
  reviewPrompts,
  ROLES,
  STATES,
} from "./prompts.ts";
import {
  checkCommandOf,
  checkFailure,
  checkRecordProblem,
  checkTurn,
  failedCheckOf,
  passedCheckFor,
} from "./check.ts";
import { capture, captureStateOf } from "./capture.ts";
import { runInGroup } from "./command-group.ts";
import { type Found, scopeOf } from "./scope.ts";
import {
  citedTextOf,
  investigationsOf,
  requirementsOf,
} from "../../_lib/issue.ts";
import {
  type Finding,
  findingsOf,
  proofOf,
  proofUnaccepted,
  treat,
  type Treated,
} from "./treatments.ts";
import {
  type Recheck,
  recheckAll,
  recheckOf,
  rerunByProof,
  suppressionOf,
} from "./rechecks.ts";
import { runProof } from "./proof.ts";
import {
  faultWithoutProof,
  checkAssessment,
  checkVotes,
  exchangeNeeded,
  needsProposalExchange,
  measurementNotes,
  revisionOf,
  tokenFor,
  type Report,
  type Stage,
  type Pair,
} from "./evidence.ts";
import {
  type Confirmation,
  type EffectiveReview,
  reviewHistory,
  agreementPeriod,
  previousMatches,
  tracked,
  groupOf,
  confirmationsOf,
  waiversOf,
  panelContext,
  project,
  sealPanel,
  decisionHistory,
  needsReview,
  decisionProblem,
  decisionTarget,
  effective,
  findingKey,
  pendingProblem,
  reviewRoute,
} from "./decisions.ts";

const CHILD_TIMEOUT_MS = 3_600_000;

const agreedTextOf = (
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

const restack = (
  worktree: string,
  stored: Record<string, unknown>,
  launch: Launch,
): WorktreeState | Problem => {
  const read = () => worktreeStateOf(worktree, stored, launch);
  const state = read();
  if (state.done || !state.restackOnto) return state;
  const onto = state.restackOnto;
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return issueText;
  const reset = runQuiet("git", ["reset", "--soft", onto], worktree);
  if (reset.status !== 0)
    return {
      reason: "commit-failed",
      next: retryCommit(worktree),
      detail: outputOf(reset),
    };
  if (runQuiet("git", ["diff", "--cached", "--quiet"], worktree).status === 0)
    return read();
  const committed = runQuiet(
    "git",
    ["commit", "-m", commitMessageOf(launch.issue, issueText.title)],
    worktree,
  );
  return committed.status === 0
    ? read()
    : {
        reason: "commit-failed",
        next: retryCommit(worktree),
        detail: outputOf(committed),
      };
};

type Settled =
  | { problem: null; tree: string; checks: Record<string, unknown> }
  | { problem: Problem; tree: string | null; checks: Record<string, unknown> };

const retryHandoff = (prepared: Prepared) => {
  const current = currentHandoff(prepared);
  return current &&
    isDeepStrictEqual(current.integration, prepared.stored.integration) &&
    isDeepStrictEqual(current.checks, prepared.stored.checks)
    ? current
    : null;
};

const settleTurn = async (
  worktree: string,
  prepared: Prepared,
  title: string,
  action: "implement" | "integrate" | ResumedRound["action"],
  retry?: NonNullable<ReturnType<typeof retrySnapshot>>,
): Promise<Settled> => {
  const { gate, stored, launch } = prepared;
  const tree = treeHash(gate.root);
  const changed = (): Problem => ({
    reason: "tree-changed",
    detail: "The working tree changed during settlement.",
    next: resumeWith(worktree),
  });
  const previous = failedCheckOf(stored);
  if (previous?.joined) {
    return {
      tree,
      checks: {},
      problem: {
        reason: "check-failed",
        detail: previous.log_tail,
        next: resumeWith(worktree),
      },
    };
  }
  if (!tree) return { tree, checks: {}, problem: changed() };
  const before =
    retry ?? (stored.integration ? retrySnapshot(prepared, tree) : null);
  const check = await checkTurn(
    worktree,
    gate.root,
    stored,
    !!stored.trial || !!retry,
    gate.dir,
    tree,
  );
  const afterCheck =
    before && (retry || check?.timed_out)
      ? retrySnapshot(prepared, tree)
      : null;
  const stable =
    afterCheck &&
    afterCheck.inputs === before?.inputs &&
    (!before.hasOutput || afterCheck.hasOutput) &&
    stableRecords(before.records, afterCheck.records, check);
  if (check?.timed_out && stable) check.retry_digest = afterCheck.digest;
  if (check?.outcome === "failed") check.action = action;
  const checks =
    check === null ? {} : { checks: [...listOf(stored, "checks"), check] };
  if (check?.changed)
    return { tree: treeHash(gate.root), checks, problem: changed() };
  const latest = check ?? previous;
  if (latest?.outcome === "failed")
    return {
      tree,
      checks,
      problem: checkFailure(
        worktree,
        latest,
        !latest.timed_out &&
          action !== "continue" &&
          check !== null &&
          checkCommandOf(worktree) !== null,
      ),
    };
  if (
    retry &&
    (!check ||
      !retryHandoff(prepared) ||
      !stable ||
      issueChange(launch, worktree) ||
      reviewTree(prepared, objectOf(stored.implement)?.session_id).problem)
  )
    return { tree, checks: {}, problem: changed() };
  const changes = uncommittedOf(worktree);
  const current = treeHash(gate.root);
  if (current !== tree) return { tree: current, checks, problem: changed() };
  if (typeof changes === "string" && changes !== "") {
    const problem = commitAll(
      worktree,
      commitOntoOf(stored, launch),
      commitMessageOf(launch.issue, title),
      tree,
    );
    if (problem) return { tree: treeHash(gate.root), checks, problem };
  }
  const state = restack(worktree, stored, launch);
  const after = treeHash(gate.root);
  if (after !== tree) return { tree: after, checks, problem: changed() };
  return {
    tree,
    checks,
    problem:
      "reason" in state
        ? state
        : notDoneOf(worktree, state, action !== "continue"),
  };
};

const issueChange = (
  launch: Launch,
  worktree: string,
  purpose?: "inspect" | DesignInspection,
): Problem | null => {
  const agreed = agreedTextOf(launch, worktree, purpose);
  return "reason" in agreed ? agreed : null;
};

const alreadyImplemented = (worktree: string): string =>
  `The implementing session of ${worktree} has finished.`;

interface Outcome extends ChildOutcome {
  completedWithoutSession?: boolean;
  provider: Provider;
  reply: Record<string, unknown> | string;
}

const NO_SESSION: Record<Exclude<Provider, "agy">, string> = {
  claude: "No conversation found with session ID",
  codex: NO_ROLLOUT,
};

const COMMAND: Record<Provider, string> = {
  claude: "claude -p",
  codex: "codex exec",
  agy: "agy",
};

const noSessionOf = (outcome: Outcome, expectedId: string): boolean =>
  outcome.provider === "agy"
    ? agyConversationLost(outcome, expectedId)
    : outcome.code !== 0 &&
      outcome.stderr.includes(NO_SESSION[outcome.provider]);

const countsTokens = (
  provider: Provider,
): provider is Exclude<Provider, "claude"> => provider !== "claude";

const tailOf = (outcome: ChildOutcome): string =>
  oneLine(outcome.stderr.split("\n").slice(-3).join(" "));

const failureOf = (outcome: Outcome): string | null => {
  const command = COMMAND[outcome.provider];
  if (outcome.sessionError !== undefined)
    return `${outcome.sessionError}. launch.ts ended ${command}.`;
  if (outcome.timedOut)
    return `${command} was ended at its ${CHILD_TIMEOUT_MS} ms limit. ${tailOf(outcome)}`;
  if (outcome.code !== 0)
    return `${command} exited ${outcome.code}. ${tailOf(outcome)}`;
  return null;
};

const replyOf = (outcome: Outcome) => failureOf(outcome) ?? outcome.reply;

const claudeReplyOf = (
  outcome: ChildOutcome,
  everyTurn = false,
): Record<string, unknown> | string => {
  if (!everyTurn)
    return (
      parseObject(outcome.stdout) ??
      `claude -p printed no JSON object. ${tailOf(outcome)}`
    );
  const turns = eventsOf(outcome.stdout).filter(
    (event) => event.type === "result",
  );
  if (turns.length === 0)
    return `claude -p printed no result event. ${tailOf(outcome)}`;
  const said = turns.map((turn) => turn.result).filter(nonEmpty);
  return {
    ...turns.at(-1),
    result: said.map((text) => text.trim()).join("\n\n"),
  };
};

interface SessionReply extends Record<string, unknown> {
  session_id: string;
}

function workReply(reply: Record<string, unknown>) {
  const report = reportOf(reply.structured_output) ?? reportOf(reply.result);
  return report
    ? { reply: report.outside, report }
    : { reply: typeof reply.result === "string" ? reply.result : "" };
}

const sessionReplyOf = (outcome: Outcome): SessionReply | string => {
  const reply = replyOf(outcome);
  if (typeof reply === "string") return reply;
  if (typeof reply.session_id !== "string")
    return "the JSON claude -p printed has no session_id string.";
  return reply as SessionReply;
};

const spentOf = (provider: Provider, reply: Record<string, unknown>) =>
  countsTokens(provider)
    ? { usage: reply.usage }
    : { cost_usd: reply.total_cost_usd };

const recordedUsageOf = (provider: Provider, reply: Record<string, unknown>) =>
  countsTokens(provider) ? { usage: reply.usage } : {};

const sinceBaseline = <T extends Record<string, unknown>>(
  provider: Provider,
  reply: T,
  baseline: Usage,
): T =>
  countsTokens(provider)
    ? { ...reply, usage: usageSince(reply.usage, baseline) }
    : reply;

const baselineOf = (stored: Record<string, unknown>, thread: unknown): Usage =>
  typeof thread === "string"
    ? addUsage(NO_USAGE, objectOf(stored.thread_usage)?.[thread])
    : NO_USAGE;

const latestThreadUsage = (launchPath: string): Record<string, unknown> => {
  const threads = objectOf(readJson(launchPath))?.thread_usage;
  return threads === undefined ? {} : { thread_usage: threads };
};

const shownOf = (
  provider: Provider,
  reply: Record<string, unknown>,
  work: { reply: string; report?: WorkReport },
) => ({
  result: work.report ? work.reply : reply.result,
  ...(work.report && { report: work.report }),
  ...spentOf(provider, reply),
  duration_ms: reply.duration_ms,
});

interface ImplementChild {
  outcome: Outcome;
  resumed: boolean;
  issueDigest: unknown;
  base: Record<string, unknown>;
  baseline: Usage;
}

interface Implemented extends Prepared {
  implemented: string;
  child: ChildCall;
}

const childAt = (call: WorktreeCall): Implemented | Problem => {
  const prepared = implementedAt(call.worktree);
  if ("reason" in prepared) return prepared;
  const provider = providerOf(call, prepared.stored);
  return typeof provider === "string"
    ? { ...prepared, child: { ...call, provider } }
    : provider;
};

const noteThreadUsage = (
  launchPath: string,
  current: Record<string, unknown> | null,
  reply: Record<string, unknown>,
): void => {
  if (current === null) return;
  const threads = objectOf(current.thread_usage) ?? {};
  const thread = String(reply.session_id);
  writeLaunch(launchPath, {
    ...current,
    thread_usage: {
      ...threads,
      [thread]: maxUsage(addUsage(NO_USAGE, threads[thread]), reply.usage),
    },
  });
};

const runChild = async (
  provider: Provider,
  run: ChildRun,
  launchPath: string,
  phase: Phase,
): Promise<Outcome> => {
  const once = { claude: runClaudeOnce, codex: runCodexOnce, agy: runAgyOnce }[
    provider
  ];
  const outcome = await once({
    ...run,
    role: run.role ?? phase.side ?? phase.action,
    side: phase.side,
  });
  holding?.ended();
  const root = dirname(launchPath);
  if (!countsTokens(provider)) {
    const reply = claudeReplyOf(outcome, run.everyTurn);
    const data = typeof reply === "string" ? {} : reply;
    recordUsage(root, phase, provider, {
      session_id: data.session_id,
      duration_ms:
        typeof data.duration_ms === "number"
          ? data.duration_ms
          : outcome.durationMs,
      output_tokens: objectOf(data.usage)?.output_tokens,
      cost_usd: data.total_cost_usd,
    });
    return { ...outcome, provider, reply };
  }
  const events = eventsOf(outcome.stdout);
  const parsed =
    provider === "agy"
      ? agyReplyOf(events, run.schema !== undefined)
      : codexReplyOf(events);
  const session = typeof parsed === "string" ? run.resume : parsed.session_id;
  const stored = objectOf(readJson(launchPath));
  const baseline = baselineOf(stored ?? {}, run.fork ? run.resume : session);
  const event =
    provider === "agy"
      ? objectOf(events.findLast((e) => e.event === "result")?.result)
      : events.findLast((e) => e.type === "turn.completed");
  recordUsage(root, phase, provider, {
    session_id: session,
    baseline: baseline.output_tokens,
    duration_ms: outcome.durationMs,
    output_tokens: objectOf(event?.usage)?.output_tokens,
    cost_usd: event?.total_cost_usd,
  });
  if (typeof parsed !== "string") noteThreadUsage(launchPath, stored, parsed);
  const reply =
    typeof parsed === "string"
      ? `${parsed} ${tailOf(outcome)}`
      : { ...parsed, duration_ms: outcome.durationMs };
  const completedWithoutSession =
    typeof parsed === "string" &&
    (provider === "agy"
      ? event?.status === "SUCCESS" && nonEmpty(event.response)
      : !!event && nonEmpty(codexMessage(events)));
  return { ...outcome, provider, reply, completedWithoutSession };
};

const implementingRun = ({ worktree, model, effort }: WorktreeCall) => ({
  model,
  effort,
  schema: undefined,
  cwd: worktree,
  timeoutMs: CHILD_TIMEOUT_MS,
  everyTurn: true,
});

const reportingRun = (call: WorktreeCall) => ({
  ...implementingRun(call),
  schema: reportSchema,
  writeReport: true,
});

const resumeImplementing = (
  call: ChildCall,
  prompt: string,
  resume: string,
  launchPath: string,
  phase: Phase,
): Promise<Outcome> =>
  runChild(
    call.provider,
    { ...reportingRun(call), prompt, resume },
    launchPath,
    phase,
  );

const verificationTurn =
  (prepared: Prepared, call: ChildCall): Ask =>
  async (cwd, prompt, role) => {
    if (role !== "resolve" && role !== "mapping")
      prompt = preflight(false) + prompt;
    const outcome = await runChild(
      call.provider,
      { ...implementingRun(call), cwd, prompt, role },
      prepared.launchPath,
      { action: "verification", round: 1 },
    );
    const reply = sessionReplyOf(outcome);
    if (typeof reply !== "string")
      return { session_id: reply.session_id, result: reply.result };
    const { code, timedOut, launchFailed, completedWithoutSession } = outcome;
    if (launchFailed) return { reason: "launch", detail: reply };
    if (timedOut) return { reason: "timeout", detail: reply };
    if (code === null) return { reason: "interrupt", detail: reply };
    if (code !== 0) return { reason: "exit", code, detail: reply };
    const hasBody =
      completedWithoutSession ?? nonEmpty(objectOf(outcome.reply)?.result);
    return {
      reason: hasBody ? "missing-session" : "missing-result",
      detail: reply,
    };
  };

const verifyBeforeWork = async (
  prepared: Prepared,
  call: ChildCall,
  body: string,
) => {
  if (prepared.stored.verification === undefined) return null;
  const problem = await verify(
    prepared,
    body,
    verificationTurn(prepared, call),
  );
  return issueChange(prepared.launch, prepared.gate.root) ?? problem;
};

const integrate = (
  prepared: Prepared,
  session: unknown,
  call: ChildCall,
  action = "implement",
) =>
  integrateCopy(
    prepared,
    session,
    verificationTurn(prepared, call),
    () => issueChange(prepared.launch, prepared.gate.root),
    action,
  );

const comparisonOf = async (
  { gate, stored, launch }: Prepared,
  tree: string | null,
) => {
  const paths = objectOf(stored.verification)?.paths;
  return Array.isArray(paths)
    ? {
        test_comparison: await compareTests(
          gate.root,
          launch.base,
          tree,
          paths.filter(nonEmpty),
        ),
      }
    : {};
};

const restorable = (
  { gate: { root }, launch, stored }: Prepared,
  current: string,
) => {
  const { tree, base } = appliedImplementation(stored);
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
    treeHash(root) === tree
  );
};

export const implement = async (given: WorktreeCall): Promise<Result> => {
  const { worktree, fresh } = given;
  const prepared = preparedAt(worktree);
  const stop = (problem: Problem, extra?: Record<string, unknown>) =>
    stopped("implement", problem, {
      ...(prepared && parallelFields(prepared.stored)),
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
  const state = implementStateOf(stored);
  if (state === "finished" && !fresh)
    return stop({
      reason: "already-implemented",
      next: recoverWith(
        worktree,
        "fresh",
        "人が実装・レビュー記録の破棄を選んだ場合だけ新しく始める。",
      ),
      detail: alreadyImplemented(worktree),
    });
  const issueText = agreedTextOf(launch, worktree, "start");
  if ("reason" in issueText) return stop(issueText);

  const parallel = stored.verification !== undefined;
  if (
    given.resumePartial &&
    (!parallel || !objectOf(stored.implement)?.dir || fresh)
  )
    return stop({
      reason: "confirmation-mismatch",
      detail: "No matching interrupted implementation.",
    });
  if (parallel && objectOf(stored.verification)?.base !== launch.base)
    return stop({
      reason: "verification-failed",
      detail: "Confirm the agreement against the new base before starting.",
    });
  if (parallel && fresh) {
    if (!currentHandoff(prepared))
      return stop({
        reason: "verification-failed",
        detail: "Stale implementation handoff.",
      });
    const current = treeHash(gate.root);
    if (!current || !restorable(prepared, current))
      return stop({
        reason: "verification-failed",
        detail: "Cannot restore implementation over external changes.",
      });
    const applied = appliedImplementation(stored);
    const {
      recorded_runs,
      publications,
      agreement_generation,
      verification,
      invalidated_verification_dirs,
      invalidated_work,
      thread_usage,
    } = stored;
    writeLaunch(
      join(gate.dir, "before-fresh-" + randomUUID() + ".json"),
      stored,
    );
    stored = prepared.stored = {
      ...launch,
      provider,
      recorded_runs,
      publications,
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
  const earlierWork = objectOf(stored.implement);
  const directory = parallel
    ? !fresh && nonEmpty(earlierWork?.dir)
      ? earlierWork.dir
      : join(gate.dir, "implementation-" + randomUUID())
    : worktree;
  if (
    parallel &&
    !fresh &&
    earlierWork?.dir &&
    (dirname(directory) !== gate.dir ||
      !existsSync(directory) ||
      git(["rev-parse", "--show-toplevel"], directory) !== directory)
  )
    return stop({
      reason: "verification-failed",
      detail: "Cannot resume the saved implementation directory.",
    });
  if (parallel && !existsSync(directory)) {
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
  const confirmed =
    parallel && !fresh
      ? resumeTree(prepared, directory, given.resumePartial)
      : undefined;
  if (typeof confirmed === "object") return stop(confirmed);
  const attempt = parallel ? parallelRun(prepared, directory, confirmed) : null;
  const answered = (reply: Record<string, unknown>) =>
    nonEmpty(reply.session_id) &&
    (nonEmpty(reply.result) || !!reportOf(reply.structured_output));
  const savedReply = stored.pending_implementation ?? earlierWork?.pending;
  if (attempt && savedReply && !answered(objectOf(savedReply) ?? {}))
    return stop({
      reason: "child-failed",
      detail: "Missing saved implementation completion answer.",
      next: recoverWith(
        worktree,
        "fresh",
        "完了回答が空のため再利用できません。作業を保全し、人が実装のやり直しを選んだ場合だけ fresh を使ってください。",
      ),
    });
  if (attempt && !attempt.start())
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

  const startNew = async (): Promise<ImplementChild> => {
    const { recorded_runs, publications, invalidated_verification_dirs } =
      stored;
    const started = {
      issue_digest: launch.issue_digest,
      agreement_generation: stored.agreement_generation,
      started_at: new Date().toISOString(),
    };
    const recordOn = (session_id?: string) => ({
      ...launch,
      agreement_generation: stored.agreement_generation,
      verification: stored.verification,
      invalidated_verification_dirs,
      recorded_runs,
      publications,
      provider,
      implement: { session_id, ...started },
    });
    const sessionId = provider === "claude" ? randomUUID() : undefined;
    const base = recordOn(sessionId);
    const startedSession = (id?: string) =>
      parallel
        ? saveWork({
            ...started,
            session_id: id,
            dir: directory,
            base: launch.base,
          })
        : writeLaunch(launchPath, recordOn(id));
    startedSession(sessionId);
    const onSession = sessionId === undefined ? startedSession : undefined;
    const prompt =
      promptFor(launch.issue, launch.repository, issueText) +
      "\n" +
      preflight(true) +
      (parallel
        ? "\nIndependent verification runs concurrently. Run the agreed implementation checks here before submitting. Prefer new test files and explain edits to existing tests."
        : "");
    const outcome = await runChild(
      provider,
      { ...reportingRun(worker), prompt, sessionId, onSession },
      launchPath,
      { action: "implement", round: 1 },
    );
    return {
      outcome,
      resumed: false,
      issueDigest: launch.issue_digest,
      base,
      baseline: NO_USAGE,
    };
  };
  const resume = async (): Promise<ImplementChild> => {
    const earlier = objectOf(stored.implement) ?? {};
    const prompt =
      resumePrompt(launch.issue, launch.repository, issueText, launch.base) +
      reservedTests(stored) +
      "\n" +
      preflight(true);
    const baseline = baselineOf(stored, earlier.session_id);
    const outcome = await resumeImplementing(
      worker,
      prompt,
      earlier.session_id as string,
      launchPath,
      { action: "implement", round: 1 },
    );
    return noSessionOf(outcome, earlier.session_id as string)
      ? startNew()
      : {
          outcome,
          resumed: true,
          issueDigest: earlier.issue_digest,
          base: stored,
          baseline,
        };
  };
  let blocked: Problem | undefined;
  let termination = "child-failed";
  let workerMs = 0;
  const complete = async () => {
    const earlier = objectOf(stored.implement);
    const pending = objectOf(savedReply);
    if (
      !fresh &&
      pending &&
      earlier?.agreement_generation === stored.agreement_generation &&
      earlier?.issue_digest === launch.issue_digest &&
      nonEmpty(pending.session_id) &&
      pending.session_id === earlier.session_id
    ) {
      termination = "reused";
      return {
        base: stored,
        resumed: true,
        issueDigest: earlier.issue_digest,
        reply: pending,
      };
    }
    const started = Date.now();
    const child =
      state === "unfinished" && !fresh ? await resume() : await startNew();
    workerMs = Date.now() - started;
    const { timedOut, launchFailed, code } = child.outcome;
    termination = timedOut
      ? "timeout"
      : launchFailed
        ? "launch"
        : code === null
          ? "interrupt"
          : code !== 0
            ? "exit"
            : "invalid-response";
    const replied = sessionReplyOf(child.outcome);
    if (typeof replied === "string") return replied;
    if (parallel && !answered(replied))
      return "Missing implementation session or completion answer.";
    for (const value of [replied.structured_output, replied.result]) {
      const outside = (
        typeof value === "string" ? parseObject(value) : objectOf(value)
      )?.outside;
      const marker = "preflight:";
      if (
        typeof outside !== "string" ||
        !outside.trimStart().startsWith(marker)
      )
        continue;
      const condition =
        conditionOf(outside.trimStart().slice(marker.length).trim()) ??
        "feature";
      blocked = {
        reason: "check-environment",
        detail: "implementation: " + condition,
        next: resumeWith(
          worktree,
          "実装担当のシェルで不足条件を直し、resume で検査の前提を再確認する。",
        ),
      };
      return blocked.detail;
    }
    const reply = sinceBaseline(provider, replied, child.baseline);
    if (parallel) {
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
            ...workReply(reply),
            ...recordedUsageOf(provider, reply),
            at: new Date().toISOString(),
          },
          reply,
        )
      )
        return "Stale implementation or unreadable tree.";
    }
    return { ...child, reply };
  };
  const ask = verificationTurn(prepared, call);
  let partial: string | null = null;
  const [child, verification] = await Promise.all([
    complete().then((result) => {
      if (attempt && typeof result === "string") {
        partial = treeHash(directory);
        attempt.implemented(
          blocked?.reason ?? termination,
          workerMs,
          result,
          partial,
        );
      } else
        attempt?.implemented(
          termination === "reused" ? termination : "submitted",
          workerMs,
        );
      return result;
    }),
    verify(
      prepared,
      issueText.body,
      attempt?.track(ask) ?? ask,
      attempt?.checked,
    ).then((problem) => {
      attempt?.verified(problem);
      return problem;
    }),
  ]);
  if (parallel && !currentHandoff(prepared))
    return stop(
      verification ?? {
        reason: "verification-failed",
        detail: "Stale implementation handoff.",
      },
    );
  if (blocked)
    return stop(issueChange(launch, worktree) ?? verification ?? blocked);
  const submitted = parallel ? treeHash(directory) : null;
  if (
    parallel &&
    typeof child === "string" &&
    submitted !== partial &&
    verification
  )
    return stop(issueChange(launch, worktree) ?? verification);
  if (
    parallel &&
    submitted !==
      (typeof child === "string" ? partial : objectOf(stored.implement)?.tree)
  )
    return stop({
      reason: "verification-failed",
      detail: "Submitted implementation changed in " + directory,
    });
  if (parallel && !stored.delivered_implementation) {
    const tree = submitted;
    if (!tree || !restoreImplementation(prepared, tree))
      return stop({
        reason: "verification-failed",
        detail: "Cannot restore implementation from " + directory,
      });
    if (typeof child === "string")
      saveWork({ ...objectOf(stored.implement), partial: tree });
    else {
      stored.delivered_implementation = tree;
      writeLaunch(launchPath, stored);
    }
  }
  if (parallel && (verification || typeof child === "string")) {
    const drift = issueChange(launch, worktree);
    if (drift) return stop(drift);
  }
  if (verification) return stop(verification);
  if (typeof child === "string")
    return stop({ reason: "child-failed", detail: child });
  const { reply } = child;
  if (parallel) child.base = stored;
  const conflict = await integrate(prepared, reply.session_id, call);
  if (conflict) return stop(conflict);

  if (stored.integration)
    Object.assign(child.base, { integration: stored.integration });
  const {
    checks,
    problem: unsettled,
    tree,
  } = await settleTurn(
    worktree,
    { ...prepared, stored: child.base },
    issueText.title,
    "implement",
  );
  const finished = {
    session_id: reply.session_id,
    tree,
    issue_digest: child.issueDigest,
    agreement_generation: stored.agreement_generation,
    ...workReply(reply),
    ...recordedUsageOf(provider, reply),
    at: new Date().toISOString(),
  };
  const comparison = await comparisonOf(prepared, tree);
  if (
    !unsettled &&
    "test_comparison" in comparison &&
    treeHash(gate.root) !== tree
  ) {
    writeLaunch(launchPath, { ...child.base, ...checks });
    return stop({
      reason: "tree-changed",
      detail: "The working tree changed during final comparison.",
      next: resumeWith(worktree),
    });
  }
  if (parallel && !currentHandoff(prepared))
    return stop({
      reason: "verification-failed",
      detail: "Handoff changed during implementation checks.",
    });
  writeLaunch(launchPath, {
    ...child.base,
    ...comparison,
    ...checks,
    ...latestThreadUsage(launchPath),
    implement:
      parallel && stored.pending_implementation ? stored.implement : finished,
    pending_implementation: undefined,
    delivered_implementation: undefined,
    previous_implementation: undefined,
    previous_implementation_base: undefined,
  });
  const shown = {
    session_id: reply.session_id,
    tree,
    ...shownOf(provider, reply, finished),
    ...(child.resumed ? { resumed: true } : {}),
  };
  if (unsettled !== null) return stop(unsettled, shown);
  return { action: "implement", ok: true, ...shown };
};

type Verdict = "accepted" | "rejected";

interface Review {
  findings: Finding[];
  previous: Record<string, unknown>[];
  verified: unknown;
  session_id: unknown;
  cost_usd?: unknown;
  usage?: unknown;
  duration_ms: unknown;
}

interface TreatedReview extends Review {
  treatments: Treated[];
}

interface CarriedReport extends Report {
  passed?: boolean;
}

interface EvaluationDraft {
  binding: string;
  at: string;
  rerun: Recheck[];
  reviews: Record<Side, TreatedReview>;
  carried: CarriedReport[];
  revised?: Report[];
  batches: Partial<
    Record<
      Side,
      { output: unknown; resume?: string; usage?: unknown; cost_usd?: unknown }
    >
  >[];
  detail?: string;
}

type Unaccepted = { unaccepted: string | null };

const verdictOf = (rejected: boolean): Verdict =>
  rejected ? "rejected" : "accepted";

const quoted = (values: readonly unknown[]): string =>
  values.map((value) => `\`${String(value)}\``).join(", ");

const repeatedIn = (values: readonly unknown[]) => {
  const seen = new Set<unknown>();
  const repeated = new Set<unknown>();
  for (const value of values) (seen.has(value) ? repeated : seen).add(value);
  return [...repeated];
};

const PREVIOUS_UNSHAPED =
  "`previous` must be an array whose every element has a string `key` and a `state` of fixed, open, or withdrawn.";

const previousOf = (
  value: unknown,
  keys: readonly string[],
): Record<string, unknown>[] | string => {
  if (!Array.isArray(value)) return PREVIOUS_UNSHAPED;
  const judged = value.map(objectOf);
  const named = judged.map((judgment) => judgment?.key);
  const shaped = judged.every(
    (judgment) =>
      typeof judgment?.key === "string" && STATES.includes(judgment.state),
  );
  if (!shaped) return PREVIOUS_UNSHAPED;
  const names = new Set(named);
  const missing = keys.filter((key) => !names.has(key));
  if (previousMatches(judged as Record<string, unknown>[], keys))
    return judged as Record<string, unknown>[];
  const unknown = [...names.difference(new Set(keys))];
  const repeated = repeatedIn(named);
  const parts = [
    ...(missing.length > 0 ? [`it misses ${quoted(missing)}`] : []),
    ...(unknown.length > 0
      ? [`it names ${quoted(unknown)}, which the earlier round did not report`]
      : []),
    ...(repeated.length > 0
      ? [`it judges ${quoted(repeated)} more than once`]
      : []),
  ];
  return `\`previous\` must judge each earlier key exactly once, but ${parts.length > 0 ? parts.join(", and ") : "it does not"}.`;
};

const assessmentsUnaccepted = (value: unknown): string | null => {
  const assessments = objectOf(value);
  if (assessments === null)
    return `\`assessments\` must be an object with a non-blank string in ${quoted(ASSESSED)}.`;
  const blank = ASSESSED.filter((name) => !nonEmpty(assessments[name]));
  return blank.length === 0
    ? null
    : `\`assessments\` must have a non-blank string in ${quoted(blank)}.`;
};

function regularFilesIn(root: string, tree: string, paths: string[]) {
  const files = new Set<string>();
  const candidates = paths.filter(
    (path) =>
      !path.includes("\0") &&
      path.split("/").every((part) => part && part !== "." && part !== ".."),
  );
  if (!candidates.length) return files;
  const listed = git(
    ["--literal-pathspecs", "ls-tree", "-z", tree, "--", ...candidates],
    root,
  );
  if (!listed?.endsWith("\0")) return files;
  for (const entry of listed.split("\0")) {
    if (/^100(?:644|755) blob [0-9a-f]+\t/.test(entry))
      files.add(entry.slice(entry.indexOf("\t") + 1));
  }
  return files;
}

const DOCUMENTS_UNSHAPED =
  "`documents` must be an array whose every element is an object with a string `path`, a `role` of current, historical, or proposal, and a non-blank `reason`.";

const documentsUnaccepted = (
  value: unknown,
  root: string,
  tree: string,
): string | null => {
  if (!Array.isArray(value)) return DOCUMENTS_UNSHAPED;
  const documents = value.map(objectOf);
  const shaped = documents.every(
    (document) =>
      typeof document?.path === "string" &&
      ROLES.includes(document.role) &&
      nonEmpty(document.reason),
  );
  if (!shaped) return DOCUMENTS_UNSHAPED;
  const paths = documents.map((document) => document?.path as string);
  const unique = [...new Set(paths)];
  const files = regularFilesIn(root, tree, unique);
  const outside = unique.filter((path) => !files.has(path));
  if (outside.length > 0) {
    return `\`documents\` lists ${quoted(outside)}, which is not a regular file of this repository in this worktree as \`git ls-files\` prints it; name such a file in \`assessments.documentation\` instead.`;
  }
  const repeated = repeatedIn(paths);
  return repeated.length === 0
    ? null
    : `\`documents\` lists ${quoted(repeated)} more than once; list each path once.`;
};

const handoffUnaccepted = (value: unknown): string | null =>
  Array.isArray(value) && value.every(nonEmpty)
    ? null
    : "`handoff` must be an array of non-blank strings.";

export const publishedUnaccepted = (
  { assessments, documents, handoff }: Record<string, unknown>,
  root: string,
  tree: string,
): string | null =>
  assessmentsUnaccepted(assessments) ??
  documentsUnaccepted(documents, root, tree) ??
  handoffUnaccepted(handoff);

const reviewOf = (
  provider: Provider,
  reply: Record<string, unknown>,
  keys: readonly string[] | null,
  body: string,
): Review | Unaccepted => {
  const output = objectOf(reply.structured_output);
  if (!output) return { unaccepted: null };
  const findings = findingsOf(output.findings, body);
  if ("unaccepted" in findings) return findings;
  const previous = keys === null ? [] : previousOf(output.previous, keys);
  if (typeof previous === "string") return { unaccepted: previous };
  return {
    findings,
    previous,
    verified: output.verified,
    session_id: reply.session_id,
    ...spentOf(provider, reply),
    duration_ms: reply.duration_ms,
  };
};

const FINDINGS_SHAPE =
  "its structured_output is not an object whose findings array has, in every element, a quote that is empty or a line the Issue lets the review cite, and a proof whose kind is none, test, or ast-grep with the path, content, and rule that kind asks for";

interface ReviewCall {
  phase: Phase;
  keys: readonly string[] | null;
  body: string;
  launchPath: string;
  baseline: Usage;
}

export const separateReviewer = (
  id: unknown,
  implemented: unknown,
  self: unknown,
) => nonEmpty(id) && id !== implemented && id !== self;

const runReview = async (
  provider: Provider,
  run: ChildRun,
  { keys, body, launchPath, baseline, phase }: ReviewCall,
): Promise<Review | string> => {
  const unshaped =
    keys === null
      ? FINDINGS_SHAPE
      : `${FINDINGS_SHAPE}, and whose previous array judges each earlier key exactly once as fixed, open, or withdrawn`;
  const firstReply = replyOf(await runChild(provider, run, launchPath, phase));
  if (typeof firstReply === "string") return firstReply;
  const first = sinceBaseline(provider, firstReply, baseline);
  const review = reviewOf(provider, first, keys, body);
  if (!("unaccepted" in review)) return review;
  if (!nonEmpty(first.session_id))
    return `${unshaped}, and the JSON has no session_id to ask again in.`;
  const prompt =
    review.unaccepted === null
      ? GIVE_REPLY
      : notAcceptedPrompt(review.unaccepted);
  const again = replyOf(
    await runChild(
      provider,
      {
        ...run,
        role: "again",
        prompt,
        resume: first.session_id,
        fork: undefined,
      },
      launchPath,
      phase,
    ),
  );
  if (typeof again === "string")
    return `${unshaped}; asked once more, ${again}`;
  const answered = reviewOf(
    provider,
    sinceBaseline(provider, again, baseline),
    keys,
    body,
  );
  if ("unaccepted" in answered)
    return `${unshaped}, also after asking once more.${answered.unaccepted === null ? "" : ` ${answered.unaccepted}`}`;
  return answered;
};

export const generatePublication = async (
  call: WorktreeCall,
  evidence: Record<string, unknown>,
  captured?: string,
) => {
  const prepared = childAt(call);
  if ("reason" in prepared) return prepared;
  const {
    launch,
    launchPath,
    child: { provider },
  } = prepared;
  const issue = agreedTextOf(launch, call.worktree);
  if ("reason" in issue) return issue;
  const prompt = publicationPrompt(launch.base, issue, evidence, captured);
  const run = {
    model: call.model,
    effort: call.effort,
    cwd: call.worktree,
    timeoutMs: CHILD_TIMEOUT_MS,
    tools: REVIEW_TOOLS,
    schema: publicationSchema,
    prompt,
  };
  const reply = replyOf(
    await runChild(provider, run, launchPath, {
      action: "body",
      round: Number(lastOf(prepared.stored, "reviews")?.round),
    }),
  );
  return typeof reply === "string"
    ? { error: reply }
    : { output: objectOf(reply.structured_output) };
};

const recordOf = ({
  session_id,
  findings,
  treatments,
  previous,
  verified,
  usage,
}: TreatedReview) => ({
  session_id,
  findings,
  treatments,
  previous,
  verified,
  usage,
});

const repairAnswering = (
  stored: Record<string, unknown>,
  reviewRound: unknown,
): Record<string, unknown> | null => {
  const last = lastOf(stored, "repairs");
  return last !== null && last.review_round === reviewRound ? last : null;
};

const repairReplyTo = (
  stored: Record<string, unknown>,
  reviewRound: unknown,
): string | null => {
  const repair = repairAnswering(stored, reviewRound);
  const reply = repair?.reply;
  if (typeof reply !== "string") return null;
  const toReview =
    (reportOf(repair?.report) ?? legacyReportOf(reply))?.outside ?? reply;
  return toReview !== "" ? toReview : null;
};

const headOf = (root: string): string | null => {
  const result = git(
    ["rev-parse", "HEAD", "--symbolic-full-name", "HEAD", "--"],
    root,
  );
  const match = result?.match(
    /^([0-9a-f]{40}|[0-9a-f]{64})\n(HEAD|refs\/[^\n]+)\n--$/,
  );
  if (!match) return null;
  const [, commit, branch] = match;
  return `${commit} on ${branch === "HEAD" ? "a detached HEAD" : branch}`;
};

const verifyChange = (worktree: string) =>
  guide("verify", "意図した変更なら再開する。出所が不明なら人に示す。", [
    "resume",
    worktree,
  ]);

export const review = async (call: WorktreeCall): Promise<Result> => {
  const { worktree, model, effort } = call;
  const stop = stopped.bind(null, "review");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const {
    gate,
    launchPath,
    stored,
    launch,
    implemented,
    child: { provider },
  } = prepared;
  const notDone = notDoneOf(
    worktree,
    worktreeStateOf(worktree, stored, launch),
  );
  if (notDone !== null) return stop(notDone);
  const head = headOf(gate.root);
  const unreadable = {
    reason: "worktree-unreadable",
    next: retryRead,
    detail: `Cannot read HEAD of ${worktree}.`,
  };
  if (!head) return stop(unreadable);
  const headMoved = (): Problem | null => {
    const after = headOf(gate.root);
    if (!after) return unreadable;
    if (head === after) return null;
    return {
      reason: "head-moved",
      next: guide(
        "ask",
        "前後の HEAD と git reflog を示し、復元や再開は人の判断を待つ。",
      ),
      detail: `The worktree's HEAD was ${head} before the reviews and ${after} after them.`,
    };
  };
  const { tree, problem: conflict } = reviewTree(prepared, implemented);
  if (tree === null)
    return stop({
      reason: "capture-unavailable",
      detail: `The working tree of ${worktree} has no tree id.`,
    });
  if (conflict) return stop(conflict);
  if (
    stored.verification &&
    !passedCheckFor(lastOf(stored, "checks"), tree) &&
    (launch.check_required ||
      checkCommandOf(worktree) ||
      checkDetailsOf(worktree, launch.base).command)
  ) {
    return stop({
      reason: "check-unverified",
      detail: "The integrated tree needs a passing check before review.",
      next: recoverWith(worktree, "continue", "合流後の検査を確認する。"),
    });
  }
  const treeChanged = (
    what: string,
    after = treeHash(gate.root),
  ): Problem | null => {
    return after === tree
      ? null
      : {
          reason: "tree-changed",
          next: verifyChange(worktree),
          detail: `The working tree was ${tree} before the reviews and ${after} after ${what}.`,
        };
  };
  const state = captureStateOf(prepared, tree);
  if (state.decision === "execute")
    return stop({
      reason: "not-captured",
      next: resumeWith(worktree),
      detail: `Capture ${tree} before review.`,
    });
  const captured =
    state.decision === "reused"
      ? capturedParagraph(
          state.media.output,
          state.media.names,
          join(gate.dir, "capture.ts"),
        )
      : undefined;
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText);
  const earlier = listOf(stored, "reviews");
  const round = earlier.length + 1;
  const last = currentReviewOf(stored);
  const required = last?.required ?? [];
  if (stored.trial)
    return stop({
      reason: "review-stale",
      detail: "Finish the isolated repair before reviewing.",
    });
  const pendingBefore =
    last?.issue_digest === launch.issue_digest ? last.pending : [];
  const blocked =
    reviewOrderProblem(stored) ??
    decisionProblem(gate.root, stored) ??
    (last?.tree === tree &&
    !last.unverified.length &&
    !repairAnswering(stored, last.round)
      ? pendingProblem(pendingBefore)
      : null);
  if (blocked) return stop(blocked);
  const history = reviewHistory(stored);
  const previous = tracked(
    objectOf(history.at(-1)),
    launch.issue_digest,
    history,
  );
  if (
    required.length > 0 ||
    needsReview(last) ||
    ((last?.panel || previous.length) && last?.tree !== tree)
  ) {
    const suppressed = suppressionOf(gate.root, last?.tree, tree);
    if (suppressed !== null) return stop(suppressed);
  }
  let found: Promise<Found> | null = null;
  const scope = () => (found ??= scopeOf(gate.root, launch.base, tree));
  const binding = sha256(
    JSON.stringify([
      gate.root,
      head,
      tree,
      round,
      provider,
      issueText,
      { ...stored, thread_usage: undefined },
    ]),
  );
  const draftPath = join(gate.dir, "evaluation.json");
  const savedDraft = readJson(draftPath, null);
  const draft = objectOf(savedDraft)?.draft as EvaluationDraft | undefined;
  if (draft && draft.binding !== binding)
    return stop({
      reason: "review-stale",
      detail:
        "Saved evaluation expired for round " +
        round +
        ". Restore the same agreement, base, HEAD, tree, provider and review history or move the checkpoint aside to review afresh: " +
        draftPath,
    });
  if (
    savedDraft !== undefined &&
    (!draft ||
      objectOf(savedDraft)?.seal !== sealPanel(gate.root, stored, { ...draft }))
  )
    return stop({
      reason: "review-stale",
      detail:
        "Inconsistent saved evaluation for round " +
        round +
        ". Restore the intact checkpoint before resuming: " +
        draftPath,
    });
  const rerun =
    draft?.rerun ??
    (await recheckAll(
      gate.root,
      tree,
      rerunByProof(required, last?.issue_digest !== launch.issue_digest),
      scope,
    ));
  if (rerun.length || !stored.verification) {
    const changedByRechecks =
      headMoved() ?? treeChanged("the proofs ran again");
    if (changedByRechecks !== null)
      return stop(changedByRechecks, { rechecks: rerun });
  }
  const settled = rerun.filter((recheck) => recheck.state !== "unrunnable");
  const settledByKey = Map.groupBy<unknown, Recheck>(
    settled,
    (result) => result.key,
  );
  const judged = required.filter((entry) => !settledByKey.has(entry.key));
  const reply =
    required.length === 0 ? null : repairReplyTo(stored, last?.round);
  const requiredByKey = Map.groupBy(required, (entry) => entry.key);
  const rechecked = settled.map(({ key, state }) => ({
    ...requiredByKey.get(key)?.[0],
    state,
  }));
  const checkPassed = passedCheckFor(lastOf(stored, "checks"), tree);
  const {
    keys,
    self: selfReview,
    independent: independentReview,
  } = reviewPrompts(launch, issueText, {
    checkPassed,
    captured,
    pending: pendingBefore,
    judged,
    rechecked,
    reply,
  });
  const reconsider = candidates(stored, last, true).map((t) => t.finding);
  if (reconsider.length) {
    const reminder =
      "\nReassess these earlier optional observations against the latest tree. Report only still-grounded improvements in findings, without duplicating cases already being assessed.\n" +
      JSON.stringify(reconsider);
    selfReview.prompt += reminder;
    independentReview.prompt += reminder;
  }
  const common = {
    model,
    effort,
    cwd: worktree,
    timeoutMs: CHILD_TIMEOUT_MS,
    tools: REVIEW_TOOLS,
  };
  const { body } = issueText;
  if (stored.verification) {
    const stale =
      (earlier.length ? issueChange(launch, worktree) : null) ?? headMoved();
    if (stale) return stop(stale);
    const verified = reviewTree(prepared, implemented);
    const problem =
      treeChanged("verification", verified.tree) ?? verified.problem;
    if (problem) return stop(problem);
  }
  const [self, independent] = draft
    ? [draft.reviews.self, draft.reviews.independent]
    : await Promise.all([
        runReview(
          provider,
          { ...common, ...selfReview, resume: implemented, fork: true },
          {
            phase: { action: "review", round, side: "self" },
            keys,
            body,
            launchPath,
            baseline: baselineOf(stored, implemented),
          },
        ),
        runReview(
          provider,
          { ...common, ...independentReview },
          {
            phase: { action: "review", round, side: "independent" },
            keys,
            body,
            launchPath,
            baseline: NO_USAGE,
          },
        ),
      ]);
  const results = Object.entries({ self, independent });
  const readable = Object.fromEntries(
    results.filter(([, result]) => typeof result !== "string"),
  );
  const moved = headMoved();
  if (moved !== null) return stop(moved, { reviews: readable });
  if (typeof self === "string" || typeof independent === "string") {
    const failures = results.flatMap(([side, why]) =>
      typeof why === "string"
        ? [`The ${side} review gave no readable result: ${why}`]
        : [],
    );
    return stop(
      { reason: "review-failed", detail: failures.join(" ") },
      { reviews: readable },
    );
  }
  if (!separateReviewer(independent.session_id, implemented, self.session_id)) {
    return stop({
      reason: "review-failed",
      detail: "Independent review requires a separate session.",
    });
  }
  const hasFindings =
    self.findings.length > 0 ||
    independent.findings.length > 0 ||
    previous.length > 0;
  const changedAfter =
    treeChanged("them") ?? (hasFindings ? issueChange(launch, worktree) : null);
  if (changedAfter !== null) return stop(changedAfter, { reviews: readable });

  const measure = (finding: Finding, prior?: Recheck) =>
    treat(gate.root, tree, launch.base, body, finding, scope, prior?.current);
  const withTreatments = async (review: Review): Promise<TreatedReview> => ({
    ...review,
    treatments: await Array.fromAsync(review.findings, (finding) =>
      measure(finding),
    ),
  });
  const [mine, other, carried]: [
    TreatedReview,
    TreatedReview,
    EvaluationDraft["carried"],
  ] = draft
    ? [
        structuredClone(draft.reviews.self),
        structuredClone(draft.reviews.independent),
        draft.carried,
      ]
    : await Promise.all([
        withTreatments(self),
        withTreatments(independent),
        Array.fromAsync(previous, async (report) => {
          const recheck = rerun.find((item) => item.key === report.key);
          const check = await measure(report.finding, recheck);
          return { ...report, check, recheck };
        }),
      ]);
  const reviews = { self: mine, independent: other };
  const progress: EvaluationDraft = draft ?? {
    binding,
    rerun,
    at: new Date().toISOString(),
    reviews: structuredClone(reviews),
    carried,
    batches: [],
  };
  const { monitored = [], assess: activeCases = [] } = Object.groupBy(
    carried,
    (item) =>
      item.origin === "watch" &&
      item.passed &&
      item.check.current?.verdict === "passes"
        ? "monitored"
        : "assess",
  );
  const cases: Report[] = [
    ...activeCases,
    ...SIDES.flatMap((side) =>
      reviews[side].findings.map((finding, i) => ({
        key: findingKey(round, side, i),
        side,
        finding,
        check: reviews[side].treatments[i],
        origin: "new" as const,
      })),
    ),
  ];
  if (hasFindings) {
    const changedByProofs =
      headMoved() ??
      treeChanged("the proofs ran") ??
      issueChange(launch, worktree);
    if (changedByProofs !== null) return stop(changedByProofs, { reviews });
  }
  const source = {
    round,
    tree,
    ...(checkPassed ? { review_check: "passed" } : {}),
    ...(state.decision === "reused" ? { capture: state.passed.n } : {}),
    issue_digest: launch.issue_digest,
    agreement_generation: stored.agreement_generation,
    at: progress.at,
    self: recordOf(mine),
    independent: recordOf(other),
  };
  const lines = requirementsOf(body).citable_lines.map(citedTextOf);
  const context = panelContext(gate.root, stored, source);
  const stages: Stage[] = [];
  const changed = cases.length ? await scope() : null;
  const panel = {
    context,
    lines,
    stages,
    monitored,
    watch_results: true as const,
    scope:
      changed && "scope" in changed
        ? Object.fromEntries(changed.scope)
        : changed,
  };
  const waivers = waiversOf(history, launch.issue_digest);
  const confirmations = confirmationsOf(history, launch.issue_digest).filter(
    (ref) => cases.some((report) => report.key === ref.key),
  );
  const directories = new Map<string, string>();
  let restoring = !!draft;
  const assess = async (
    phase: Stage["phase"],
    reports: Report[],
    exchange?: Pair,
  ): Promise<Stage> => {
    const input = {
      phase,
      tree,
      base: launch.base,
      issue: issueText,
      lines,
      scope: panel.scope,
      waivers,
      exchange,
      attempted: attempted(stored),
      verified: [mine.verified, other.verified],
      original: phase === "initial" ? undefined : cases,
      initial_reasons:
        exchange && stages.length > 1 ? stages[0].votes : undefined,
      confirmations,
      reconcile_proposals:
        phase === "reconsider" &&
        stages.length === 1 &&
        needsProposalExchange(stages[0]),
      cases: reports.map((report) => ({
        ...report,
        measurement: measurementNotes(report),
        token: tokenFor(context, phase, report),
      })),
    };
    const votes: Pair = { self: [], independent: [] };
    const batch = (progress.batches[stages.length] ??= {});
    const stage = { phase, cases: reports, votes };
    const proposals = stages.length === 1 ? stages[0] : undefined;
    const evaluators = SIDES.map((side) => {
      const dir = directories.getOrInsertComputed(side, () =>
        createTempDir("launch-evaluation-"),
      );
      const prepared = prepareEvaluation(
        dir,
        side,
        context,
        round,
        stages.length,
        { ...input, previous: reviews[side].previous },
      );
      const validate = (output: unknown) => {
        const answers = prepared.answers(output);
        checkAssessment(
          side,
          answers,
          stage,
          context,
          lines,
          waivers,
          confirmations,
          proposals,
        );
        votes[side] = answers;
      };
      if (batch[side]) validate(batch[side].output);
      const prompt = evaluationPrompt(side, prepared.reference);
      const ask = async (retry?: {
        error: unknown;
        resume: string;
      }): Promise<void> => {
        if (retry) {
          prepared.verify();
          const stale =
            headMoved() ??
            treeChanged("evaluation draft") ??
            issueChange(launch, worktree);
          if (stale) throw Error(stale.detail);
        }
        const run = {
          ...common,
          prompt: retry ? correctionPrompt(retry.error, prompt) : prompt,
          role: retry ? "evaluation-retry" : "evaluation",
          resume: retry?.resume,
          schema: evaluationSchema,
          evidenceDir: dir,
        };
        const result = replyOf(
          await runChild(provider, run, launchPath, {
            action: "review",
            round,
            side,
          }),
        );
        if (typeof result === "string") throw Error(side + ": " + result);
        if (retry && result.session_id !== retry.resume)
          throw Error(side + ": evaluation session changed during correction");
        const resume =
          !retry && nonEmpty(result.session_id) ? result.session_id : undefined;
        try {
          validate(result.structured_output);
        } catch (error) {
          if (
            !resume ||
            nonEmpty(objectOf(result.structured_output)?.read_error)
          )
            throw error;
          return ask({ error, resume });
        }
        batch[side] = {
          output: result.structured_output,
          resume,
          ...spentOf(provider, result),
        };
      };
      return { side, ask, verify: prepared.verify };
    });
    const pending = evaluators.filter(({ side }) => !batch[side]);
    if (restoring && pending.length) {
      if (pending.length !== 1 || progress.batches.length !== stages.length + 1)
        throw Error("Inconsistent saved evaluation stage");
      unlinkSync(draftPath);
      restoring = false;
    }
    let results = await Promise.allSettled(pending.map(({ ask }) => ask()));
    while (results.every((result) => result.status === "fulfilled")) {
      const unsupported = evaluators.flatMap(({ side, ask }) => {
        const error = faultWithoutProof(side, stage, proposals);
        return error ? [{ side, ask, error }] : [];
      });
      if (!unsupported.length) break;
      results = await Promise.allSettled(
        unsupported.map(async ({ side, ask, error }) => {
          const resume = batch[side]?.resume;
          delete batch[side];
          if (!resume) throw Error(error);
          await ask({ error, resume });
        }),
      );
    }
    const failures = results.filter((result) => result.status === "rejected");
    for (const evaluator of evaluators) evaluator.verify();
    for (const side of SIDES) {
      const review = reviews[side];
      const reply = batch[side];
      if (!reply) continue;
      if (countsTokens(provider))
        review.usage = addUsage(addUsage(NO_USAGE, review.usage), reply.usage);
      else review.cost_usd = countOf(review.cost_usd) + countOf(reply.cost_usd);
    }
    if (failures.length) {
      const stale =
        headMoved() ??
        treeChanged("assessment") ??
        issueChange(launch, worktree);
      if (stale) throw Error(stale.detail);
      const detail = failures.map((result) => String(result.reason)).join("\n");
      if (Object.keys(batch).length === 1) {
        progress.detail = detail;
        placeJson(
          draftPath,
          {
            draft: progress,
            seal: sealPanel(gate.root, stored, { ...progress }),
          },
          undefined,
          0o600,
        );
        throw Error(
          detail +
            ". Retry review with the same agreement, base, tree and history to resume " +
            phase +
            " round " +
            round,
        );
      }
      throw Error(detail);
    }
    checkVotes(stage, context, lines, waivers, confirmations, proposals);
    stages.push(stage);
    return stage;
  };
  try {
    let projection: Record<string, unknown> = {
      verdict: "accepted",
      required: [],
      rechecks: [],
    };
    if (cases.length) {
      let stage = await assess("initial", cases);
      const early = needsProposalExchange(stage);
      if (early) stage = await assess("reconsider", cases, stage.votes);
      const revised =
        progress.revised ??
        (await Array.fromAsync(cases, async (item, i) => {
          const { correction, fault } = revisionOf(stages[0], i, stage);
          if (!correction && !fault) return item;
          const finding = {
            ...item.finding,
            proof: correction ?? item.finding.proof,
          };
          if (proofUnaccepted(finding.proof) || finding.proof.kind === "none")
            throw Error("Invalid proof revision for " + item.key);
          const revisedProof =
            correction && !isDeepStrictEqual(correction, item.finding.proof);
          const [check, tested] = await Promise.all([
            revisedProof ? measure(finding) : item.check,
            fault
              ? runProof(gate.root, tree, proofOf(finding.proof), fault)
              : null,
          ]);
          const recheck =
            item.recheck && revisedProof && check.current
              ? await recheckOf(
                  {
                    key: item.key,
                    proof: finding.proof,
                    base: check.base,
                    basis: check.treatment,
                    in_scope: check.in_scope,
                  },
                  check.current,
                  scope,
                )
              : item.recheck;
          return {
            ...item,
            finding,
            check,
            recheck,
            ...(fault && tested
              ? { fault: { change: fault, result: tested } }
              : {}),
          };
        }));
      if (progress.revised || revised.some((item, i) => item !== cases[i])) {
        progress.revised = revised;
        stage = await assess("verification", revised);
      }
      if (exchangeNeeded(stages))
        await assess("reconsider", stage.cases, stage.votes);
    }
    if (restoring)
      throw Error("Inconsistent saved evaluation: no interrupted stage");
    if (previous.length || cases.length)
      projection = { panel, ...project(panel, history, source) };
    const record = {
      ...source,
      self: recordOf(mine),
      independent: recordOf(other),
      ...projection,
    };
    const sealed = {
      ...record,
      ...(projection.panel
        ? { panel_seal: sealPanel(gate.root, stored, record) }
        : { empty_seal: panelContext(gate.root, stored, record) }),
    };
    const saved = { ...sealed, ...decisionHistory(earlier, sealed) };
    const updated = { ...stored, reviews: [...earlier, saved] };
    const stale =
      headMoved() ??
      treeChanged("assessment") ??
      issueChange(launch, worktree) ??
      decisionProblem(gate.root, updated);
    if (stale) return stop(stale, { reviews });
    const threads = latestThreadUsage(launchPath);
    if (
      JSON.stringify(readJson(launchPath)) !==
      JSON.stringify({ ...stored, ...threads })
    )
      return stop({
        reason: "review-stale",
        detail: "Review history changed during assessment.",
      });
    writeLaunch(launchPath, { ...updated, ...threads });
    const active = effective(saved);
    return {
      action: "review",
      ok: true,
      round,
      tree,
      verdict: projection.verdict,
      required: active.required,
      ...(cases.length
        ? { evidence: projection.evidence, pending: active.pending }
        : {}),
      rechecks: projection.rechecks,
      reviews,
    };
  } catch (error) {
    if (restoring)
      return stop({
        reason: "review-stale",
        detail:
          "Cannot replay saved evaluation. Restore the original evidence and checkpoint " +
          draftPath +
          ". " +
          String(error),
      });
    return stop(
      { reason: "review-failed", detail: String(error) },
      { reviews, stages },
    );
  } finally {
    for (const dir of directories.values()) removeTempDir(dir);
  }
};

const repairLine = (
  entry: unknown,
  review: Record<string, unknown>,
  confirmations: Confirmation[],
): string => {
  const {
    key,
    side,
    location,
    condition,
    problem,
    action,
    reopened,
    basis,
    quote,
    proof,
    in_scope,
  } = objectOf(entry) ?? {};
  const evidence = listOf(review, "evidence")
    .map(objectOf)
    .find((item) => item?.key === key);
  const confirmed =
    evidence &&
    listOf(evidence, "confirmed").map((value) => {
      const {
        expected,
        observed,
        occurrence,
        verification,
        impact,
        comparison,
        quote,
        support,
      } = objectOf(value) ?? {};
      return {
        expected,
        observed,
        occurrence,
        verification,
        impact,
        comparison,
        quote,
        support,
      };
    });
  const resolution = confirmations.findLast((item) => item.key === key);
  const human_require = resolution && {
    round: resolution.round,
    key: resolution.selected,
    reason: resolution.reason,
  };
  return JSON.stringify({
    key,
    side,
    location,
    condition,
    problem,
    action,
    reopened,
    basis,
    quote,
    proof,
    in_scope,
    confirmed,
    human_require,
  });
};

type ResumedRound =
  | { action: "repair"; reviewRound: unknown; targets: unknown[] }
  | { action: "reread" }
  | { action: "continue"; failed?: Record<string, unknown> };

const resumeRound = async (
  prepared: Implemented,
  prompt: string,
  before: string | null,
  title: string,
  round: ResumedRound,
  trial?: Trial,
): Promise<Result> => {
  const { action } = round;
  const {
    gate,
    stored,
    launch,
    launchPath,
    implemented,
    child: call,
  } = prepared;
  const baseline = baselineOf(stored, implemented);
  const key = `${action}s`;
  const earlier = listOf(stored, key);
  const pending = objectOf(
    action === "reread" ? stored.pending_reread : stored.pending_turn,
  );
  const saved =
    pending &&
    pending.base === launch.base &&
    pending.issue_digest === launch.issue_digest &&
    pending.agreement_generation === stored.agreement_generation &&
    pending.implemented === implemented
      ? objectOf(pending.reply)
      : null;
  let reply: Record<string, unknown>;
  if (trial) {
    reply = trial.reply ?? { session_id: implemented, result: trial.reason };
  } else if (saved && nonEmpty(saved.session_id)) {
    reply = saved;
    if (nonEmpty(pending?.before)) before = pending.before;
  } else {
    const replied = sessionReplyOf(
      await resumeImplementing(call, prompt, implemented, launchPath, {
        action,
        round: earlier.length + 1,
      }),
    );
    if (typeof replied === "string")
      return stopped(action, { reason: "child-failed", detail: replied });
    reply = sinceBaseline(call.provider, replied, baseline);
    if (stored.verification) {
      const current = currentHandoff(prepared);
      if (!current)
        return stopped(action, {
          reason: "verification-failed",
          detail: "Verification handoff changed during work.",
        });
      const pendingKey =
        action === "reread" ? "pending_reread" : "pending_turn";
      const turn = {
        round,
        base: launch.base,
        issue_digest: launch.issue_digest,
        agreement_generation: stored.agreement_generation,
        implemented,
        before,
        reply,
      };
      writeLaunch(launchPath, { ...current, [pendingKey]: turn });
      Object.assign(stored, current, { [pendingKey]: turn });
    }
  }

  if (stored.verification) {
    const conflict = await integrate(
      prepared,
      trial ? implemented : reply.session_id,
      call,
      action,
    );
    if (conflict) return stopped(action, conflict);
  }
  const { checks, problem, tree } = await settleTurn(
    call.worktree,
    prepared,
    title,
    action,
  );
  const record = {
    round: earlier.length + 1,
    ...(round.action === "repair" ? { review_round: round.reviewRound } : {}),
    session_id: reply.session_id,
    tree,
    changed: tree !== before,
    ...(action === "reread"
      ? {
          issue_digest: launch.issue_digest,
          agreement_generation: stored.agreement_generation,
        }
      : {}),
    ...(round.action === "continue" && round.failed
      ? { capture: round.failed.n }
      : {}),
  };
  const entry = {
    ...record,
    ...(trial && sealedTrial(trial)),
    ...(round.action === "repair" ? { targets: round.targets } : {}),
    ...(action === "continue" ? { done: problem === null } : {}),
    ...workReply(reply),
    ...recordedUsageOf(call.provider, reply),
    at: new Date().toISOString(),
  };
  const recorded =
    action !== "reread" ||
    problem === null ||
    problem.reason === "check-failed";
  const comparison =
    action === "reread" && recorded
      ? { ...(await comparisonOf(prepared, tree)), pending_reread: undefined }
      : {};
  if (
    !problem &&
    "test_comparison" in comparison &&
    treeHash(gate.root) !== tree
  ) {
    writeLaunch(launchPath, { ...stored, ...checks });
    return stopped(action, {
      reason: "tree-changed",
      detail: "The working tree changed during final comparison.",
      next: resumeWith(call.worktree),
    });
  }
  writeLaunch(launchPath, {
    ...stored,
    ...(trial && { trial: undefined, trial_seal: undefined }),
    pending_turn: undefined,
    ...comparison,
    ...checks,
    ...latestThreadUsage(launchPath),
    ...(recorded ? { [key]: [...earlier, entry] } : {}),
  });
  const shown = { ...record, ...shownOf(call.provider, reply, entry) };
  return problem
    ? stopped(action, problem, shown)
    : { action, ok: true, ...shown };
};

const pendingRound = ({ stored, launch }: Prepared) => {
  const pending = objectOf(stored.pending_turn);
  const round = objectOf(pending?.round);
  if (
    !pending ||
    !round ||
    !stored.verification ||
    pending.base !== launch.base ||
    pending.issue_digest !== launch.issue_digest ||
    pending.agreement_generation !== stored.agreement_generation ||
    pending.implemented !== objectOf(stored.implement)?.session_id ||
    !nonEmpty(objectOf(pending.reply)?.session_id)
  )
    return null;
  return round.action === "repair" || round.action === "continue"
    ? (round as ResumedRound)
    : null;
};

const finishPending = (prepared: Implemented, round: ResumedRound) => {
  const issue = agreedTextOf(prepared.launch, prepared.gate.root);
  return "reason" in issue
    ? stopped(round.action, issue)
    : resumeRound(prepared, "", null, issue.title, round);
};

const improve = async (
  prepared: Implemented,
  issue: IssueText,
  trial: Trial,
  fresh: boolean,
): Promise<Result> => {
  const { gate, stored, launchPath, launch, child } = prepared;
  const stop = (detail: string) =>
    stopped("repair", {
      reason: "review-stale",
      detail,
      next: verifyChange(gate.root),
    });
  const { before, dir, targets } = trial;
  const phase = {
    action: "repair" as const,
    round: listOf(stored, "repairs").length + 1,
  };
  let snapshot = JSON.stringify({ ...stored, thread_usage: undefined });
  const unchanged = () =>
    JSON.stringify({
      ...objectOf(readJson(launchPath)),
      thread_usage: undefined,
    }) === snapshot;
  const save = () => {
    if (!unchanged()) return false;
    Object.assign(stored, sealedTrial(trial), latestThreadUsage(launchPath));
    writeLaunch(launchPath, stored);
    snapshot = JSON.stringify({ ...stored, thread_usage: undefined });
    return true;
  };
  if (fresh) {
    if (
      git(["clone", "--quiet", "--no-local", gate.root, "."], dir) === null ||
      (existsSync(join(dir, ".gitmodules")) &&
        git(["submodule", "update", "--init", "--recursive"], dir) === null) ||
      treeHash(dir) !== before
    )
      return stop("Cannot isolate the reviewed tree in " + dir);
    const runner = runnerOf(dir);
    if (runner && checkCommandOf(dir)) {
      const install = await runInGroup(
        [runner.file, ...runner.install],
        dir,
        CHILD_TIMEOUT_MS,
        { tail: 6000 },
      );
      if (
        "error" in install ||
        install.code !== 0 ||
        install.timedOut ||
        treeHash(dir) !== before
      )
        return stop(
          "Cannot prepare the improvement check. " + JSON.stringify(install),
        );
    }
    if (!save()) return stop("Review history changed before repair.");
    const prompt = optionalRepairPrompt(issue, launch.base, dir, targets);
    const reply = sessionReplyOf(
      await runChild(
        child.provider,
        { ...implementingRun(child), cwd: dir, prompt },
        launchPath,
        phase,
      ),
    );
    if (typeof reply === "string") trial.reason = reply;
    else trial.reply = reply;
    trial.after = treeHash(dir) ?? undefined;
    if (!save()) return stop("Review history changed during repair.");
    if (!trial.reply)
      return stopped("repair", {
        reason: "child-failed",
        detail: String(trial.reason),
        next: resumeWith(gate.root),
      });
  }
  if (!trial.decision) {
    const after = trial.after;
    if (!trial.reply || !after || treeHash(dir) !== after)
      trial.reason ??= "Interrupted or changed copy.";
    else if (
      before === after ||
      suppressionOf(dir, before, after) ||
      !touchesTargets(dir, before, after, targets)
    )
      trial.reason = "No isolated change covering the targets.";
    else {
      const patch = git(
        ["diff", "--binary", "--no-ext-diff", "--no-renames", before, after],
        dir,
      );
      if (!patch) return stop("Cannot separate the improvement patch.");
      trial.patch = patch + "\n";
      const check = await checkTurn(dir, dir, stored);
      trial.check = check;
      if (check?.outcome === "failed" || (launch.check_required && !check))
        trial.reason = "Improvement check did not pass.";
      else {
        const prompts = reviewPrompts(launch, issue, { checkPassed: !!check });
        const assess = () =>
          Promise.all(
            SIDES.map(async (side) => {
              const prompt = trialPrompt(prompts[side].prompt, before, after, {
                targets,
                reply: trial.reply?.result,
                check,
                exchange: trial.initial,
              });
              const result = replyOf(
                await runChild(
                  child.provider,
                  {
                    ...implementingRun(child),
                    everyTurn: false,
                    cwd: dir,
                    prompt,
                    schema: trialSchema,
                    tools: REVIEW_TOOLS,
                    ...(side === "self"
                      ? { resume: String(trial.reply?.session_id), fork: true }
                      : {}),
                  },
                  launchPath,
                  { action: "review", round: Number(trial.review_round), side },
                ),
              );
              return typeof result === "string"
                ? result
                : result.structured_output;
            }),
          );
        const performance = targets.some((t) => t.performance);
        const compare = async () => {
          const reviews = await assess();
          const finding =
            disagreement(reviews) ??
            (trial.initial && reviews.some((v) => typeof v === "string")
              ? disagreement(trial.initial)
              : undefined);
          const route = trialRoute(
            !!finding,
            !!trial.initial,
            approved(reviews[0], performance),
            approved(reviews[1], performance),
            trial.separate,
          );
          return { reviews, finding, route };
        };
        let comparison = await compare();
        if (comparison.route === "exchange") {
          trial.initial = comparison.reviews;
          if (!save())
            return stop("Review history changed before reconsideration.");
          comparison = await compare();
        }
        trial.reviews = comparison.reviews;
        const { route, finding } = comparison;
        if (route === "stop" && finding)
          trial.pending = {
            key: "trial-" + String(trial.review_round),
            problem: finding.problem,
            condition: finding.condition,
            question:
              "Does the agreed behavior permit this change for " +
              finding.condition +
              "?",
          };
        if (
          (route !== "keep" && route !== "separate") ||
          treeHash(dir) !== after
        )
          trial.reason =
            "The two reviews did not confirm the same improvement and preserved behavior.";
      }
    }
    trial.decision = trial.reason
      ? "skip"
      : trial.separate
        ? "separate"
        : "keep";
    if (!save()) return stop("Review history changed during repair.");
    if (!trial.reply)
      return stopped("repair", {
        reason: "child-failed",
        detail: String(trial.reason),
        next: resumeWith(gate.root),
      });
  }
  const stale = issueChange(launch, gate.root);
  if (stale) return stopped("repair", stale);
  if (trial.pending) return stopped("repair", pendingProblem([trial.pending])!);
  if (!unchanged() || !applyTrial(gate.root, trial))
    return stop(
      "Cannot separate the reviewed improvement from other edits. Preserved " +
        dir,
    );
  const round = {
    action: "repair" as const,
    reviewRound: trial.review_round,
    targets: targets.map((t) => t.key),
  };
  return resumeRound(prepared, "", before, issue.title, round, trial);
};

export const repair = async (call: WorktreeCall): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "repair");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const pending = pendingRound(prepared);
  if (pending) return finishPending(prepared, pending);
  const { gate, stored, launch } = prepared;
  if (listOf(stored, "reviews").length === 0)
    return stop({
      reason: "not-reviewed",
      next: resumeWith(worktree),
      detail: `launch.json of ${worktree} has no review record.`,
    });
  const last = currentReviewOf(stored);
  if (last === null)
    return stop({
      reason: "not-reviewed",
      next: resumeWith(worktree),
      detail: `The last review record of ${worktree} has no required array.`,
    });
  const blocked =
    reviewOrderProblem(stored) ??
    decisionProblem(gate.root, stored) ??
    (last.repairable.length ? null : pendingProblem(last.pending));
  if (blocked) return stop(blocked);
  const required = last.repairable;
  const targets = candidates(stored, last);
  if (stored.trial) {
    const trial = stored.trial as Trial;
    if (
      trial.review_round !== last.round ||
      trial.before !== last.tree ||
      trial.issue_digest !== launch.issue_digest ||
      trial.generation !== stored.agreement_generation ||
      !isDeepStrictEqual(targets, trial.targets)
    )
      return stop({
        reason: "review-stale",
        detail: "The improvement no longer matches the current review.",
      });
    const issue = agreedTextOf(launch, worktree);
    return "reason" in issue
      ? stop(issue)
      : improve(prepared, issue, trial, false);
  }
  if (
    required.length === 0 &&
    (!targets.length || repairAnswering(stored, last.round))
  ) {
    return stop({
      reason: "nothing-to-repair",
      next: resumeWith(worktree),
      detail: `The last review of ${worktree} left no required finding.`,
    });
  }
  const before = treeHash(gate.root);
  if (before !== last.tree) {
    return stop({
      reason: "review-stale",
      next: verifyChange(worktree),
      detail: `The last review saw the working tree ${String(last.tree)}, and it is ${before} now.`,
    });
  }
  if (last.issue_digest !== launch.issue_digest) {
    return stop({
      reason: "review-stale",
      next: verifyChange(worktree),
      detail: `The last review judged a version of Issue #${launch.issue} other than the agreed one.`,
    });
  }
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText);

  if (!required.length && before)
    return improve(
      prepared,
      issueText,
      {
        separate:
          process.env.TACK_SEPARATE === targets.map((t) => t.key).join(","),
        before,
        targets,
        issue_digest: launch.issue_digest,
        generation: stored.agreement_generation,
        review_round: last.round,
        dir: mkdtempSync(join(gate.dir, "improvement-")),
      },
      true,
    );
  const stopBeforeRepair = convergenceStop(worktree, stored, last);
  if (
    stopBeforeRepair?.kind === "stop" &&
    stopBeforeRepair.reason === "not-converging"
  )
    return stop(stopBeforeRepair);
  const confirmations = confirmationsOf(
    reviewHistory(stored),
    launch.issue_digest,
  );
  const prompt = repairPrompt(
    launch.issue,
    launch.base,
    required.map((item) => repairLine(item, last, confirmations)).join("\n"),
  );
  return resumeRound(prepared, prompt, before, issueText.title, {
    action: "repair",
    reviewRound: last.round,
    targets: required.map((item) => item.key),
  });
};

const readDigestOf = (stored: Record<string, unknown>): unknown => {
  if (pendingVerification(stored)) return undefined;
  const rereads = listOf(stored, "rereads");
  if (lastOf(stored, "agreement_changes")?.rereads === rereads.length)
    return null;
  const read = lastOf(stored, "rereads") ?? objectOf(stored.implement);
  return read?.agreement_generation === stored.agreement_generation
    ? read?.issue_digest
    : undefined;
};

export const reread = async (call: WorktreeCall): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "reread");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const { gate, stored, launch } = prepared;
  if (readDigestOf(stored) === launch.issue_digest) {
    return stop({
      reason: "nothing-to-reread",
      next: resumeWith(worktree),
      detail: `The implementing session of ${worktree} has already read the agreed version of Issue #${launch.issue}.`,
    });
  }
  const issueText = agreedTextOf(launch, worktree, "start");
  if ("reason" in issueText) return stop(issueText);

  const before = treeHash(gate.root);
  const verification = await verifyBeforeWork(
    prepared,
    prepared.child,
    issueText.body,
  );
  if (verification) return stop(verification);
  const prompt =
    rereadPrompt(launch.issue, launch.repository, issueText, launch.base) +
    reservedTests(stored);
  return resumeRound(prepared, prompt, before, issueText.title, {
    action: "reread",
  });
};

const capturePromptOf = (
  launch: Launch,
  { exit_code, log_tail }: Record<string, unknown>,
) =>
  captureFailedPrompt({
    ...launch,
    how:
      typeof exit_code === "number"
        ? `with exit code ${exit_code}`
        : "without an exit code",
    logTail: typeof log_tail === "string" ? log_tail : "",
  });

export const continueWork = async (
  call: WorktreeCall,
  source: "direct" | "run" = "direct",
): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "continue");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const pending = pendingRound(prepared);
  if (pending) return finishPending(prepared, pending);
  const { gate, stored, launch } = prepared;
  const timeout = failedCheckOf(stored);
  if (timeout?.timed_out && stored.verification) {
    if (source === "run") return stop(checkFailure(worktree, timeout));
    const issue = agreedTextOf(launch, worktree);
    if ("reason" in issue) return stop(issue);
    const { tree, problem } = reviewTree(prepared, prepared.implemented);
    if (!tree || tree !== timeout.tree)
      return stop({
        reason: "tree-changed",
        detail: "Inspect edits since the timed out check.",
        next: resumeWith(worktree),
      });
    if (
      !problem &&
      !timeout.changed &&
      timeout.exit_code === null &&
      nonEmpty(timeout.retry_digest) &&
      !stored.pending_implementation &&
      !stored.pending_turn &&
      !stored.pending_reread &&
      !stored.test_conflict &&
      !stored.trial &&
      readDigestOf(stored) === launch.issue_digest
    ) {
      const snapshot = retrySnapshot(prepared, tree);
      if (snapshot?.digest === timeout.retry_digest) {
        const result = await settleTurn(
          worktree,
          prepared,
          issue.title,
          "continue",
          snapshot,
        );
        const current = retryHandoff(prepared);
        if (!current)
          return stop({
            reason: "verification-failed",
            detail: "Handoff changed during final check.",
          });
        writeLaunch(prepared.launchPath, { ...current, ...result.checks });
        return result.problem
          ? stop(result.problem)
          : { action: "continue", ok: true, tree, changed: false };
      }
    }
  }
  const state = restack(worktree, stored, launch);
  if ("reason" in state) return stop(state);
  if (!state.done && state.unreadable)
    return stop({ reason: "worktree-unreadable", detail: state.detail });
  const failedCheck = failedCheckOf(stored);
  const tree = state.done && failedCheck === null ? treeHash(gate.root) : null;
  const plan = tree === null ? null : captureStateOf(prepared, tree);
  const unrepaired = plan?.decision === "execute" ? plan.failed : null;
  let prompt =
    failedCheck ??
    (state.done
      ? unrepaired && capturePromptOf(launch, unrepaired)
      : continuePrompt(
          launch.issue,
          launch.repository,
          launch.base,
          state.detail,
        ));
  if (prompt === null) {
    return stop({
      reason: "nothing-to-continue",
      next: resumeWith(worktree),
      detail: `The change in ${worktree} is already committed onto ${commitOntoOf(stored, launch)}, so no work is left to finish.`,
    });
  }
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText);

  const before = treeHash(gate.root);
  if (typeof prompt !== "string") {
    const command = checkCommandOf(worktree);
    if (source === "run" && command === null && !prompt.joined)
      return stop(checkFailure(worktree, prompt));
    prompt = checkFailedPrompt({
      ...launch,
      command: prompt.joined
        ? "joined test cases"
        : (command?.join(" ") ?? "check:feedback"),
      exitCode: prompt.exit_code,
      logTail: prompt.log_tail,
    });
  }
  const active = currentReviewOf(stored);
  if (active?.pending.length && repairAnswering(stored, active.round)) {
    prompt +=
      "\nFinish only the independent repairs and their checks. Leave pending questions and dependent repairs untouched. Repair targets:\n" +
      active.repairable.map((item) => JSON.stringify(item)).join("\n");
  }
  return resumeRound(prepared, prompt, before, issueText.title, {
    action: "continue",
    failed: unrepaired ?? undefined,
  });
};

const rejoin = async (call: WorktreeCall): Promise<Result> => {
  const prepared = childAt(call);
  if ("reason" in prepared) return stopped("integrate", prepared);
  const { gate, launch, launchPath, implemented, child } = prepared;
  const issue = agreedTextOf(launch, gate.root);
  if ("reason" in issue) return stopped("integrate", issue);
  const failure = await integrate(prepared, implemented, child, "integrate");
  if (failure) return stopped("integrate", failure);
  const { checks, problem, tree } = await settleTurn(
    gate.root,
    prepared,
    issue.title,
    "integrate",
  );
  const current = currentHandoff(prepared);
  if (!current)
    return stopped("integrate", {
      reason: "verification-failed",
      detail: "Handoff changed during checks.",
    });
  writeLaunch(launchPath, { ...current, ...checks });
  if (!problem && (!tree || treeHash(gate.root) !== tree))
    return stopped("integrate", {
      reason: "tree-changed",
      detail: "The working tree changed after settlement.",
      next: resumeWith(gate.root),
    });
  return problem
    ? stopped("integrate", problem)
    : { action: "integrate", ok: true };
};

const resumedFields = ["round", "changed", "cost_usd", "usage", "duration_ms"];
const stepsByAction = {
  integrate: { run: rejoin, fields: [], advanceOn: ["check-failed"] },
  implement: {
    run: implement,
    fields: ["cost_usd", "usage", "duration_ms", "resumed"],
    advanceOn: ["check-failed"],
  },
  reread: { run: reread, fields: resumedFields, advanceOn: ["check-failed"] },
  repair: { run: repair, fields: resumedFields, advanceOn: ["check-failed"] },
  review: {
    run: review,
    fields: ["round", "verdict", "required_keys", "cost_usd", "usage"],
    advanceOn: [],
  },
  continue: {
    run: (call: WorktreeCall) => continueWork(call, "run"),
    fields: resumedFields,
    advanceOn: ["nothing-to-continue"],
  },
  capture: {
    run: capture,
    fields: ["decision", "n"],
    advanceOn: ["capture-failed", "not-done"],
  },
};

type StepAction = keyof typeof stepsByAction;
interface Stop extends Problem {
  kind: "stop";
}
type Next = { kind: "call"; action: StepAction } | { kind: "done" } | Stop;

interface CurrentReview extends Record<string, unknown>, EffectiveReview {}

export const currentReviewOf = (
  stored: Record<string, unknown>,
): CurrentReview | null => {
  const last = objectOf(reviewHistory(stored).at(-1));
  return last !== null && Array.isArray(last.required)
    ? { ...last, ...effective(last) }
    : null;
};

const requiredKeysOf = (record: unknown): unknown[] => {
  return listOf(objectOf(record) ?? {}, "required").map(
    (entry) => objectOf(entry)?.key,
  );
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

const reviewSpentOf = (
  provider: Provider,
  reviews: Record<string, unknown>,
) => {
  const sides = SIDES.map((side) => objectOf(reviews[side]));
  return countsTokens(provider)
    ? {
        usage: sides.reduce<Usage>(
          (sum, side) => addUsage(sum, side?.usage),
          NO_USAGE,
        ),
      }
    : {
        cost_usd: sides.reduce((sum, side) => sum + countOf(side?.cost_usd), 0),
      };
};

const stepOf = (
  provider: Provider,
  action: StepAction,
  result: Result,
): Record<string, unknown> => {
  const reviews = objectOf(result.reviews);
  const fields: Record<string, unknown> =
    action === "review"
      ? {
          ...result,
          required_keys: Array.isArray(result.required)
            ? requiredKeysOf(result)
            : undefined,
          ...(reviews === null ? {} : reviewSpentOf(provider, reviews)),
        }
      : result;
  const names = ["action", "ok", ...stepsByAction[action].fields, "reason"];
  return Object.fromEntries(
    names
      .filter((name) => fields[name] !== undefined)
      .map((name) => [name, fields[name]]),
  );
};

const launchFileOf = (worktree: string): string | null => {
  const gate = gateAt(worktree);
  return gate === null ? null : join(gate.dir, LAUNCH_FILE);
};

interface SavedReply {
  reply: string;
  at: string;
  report: WorkReport | null;
}

function lastReplyOf(stored: Record<string, unknown>): SavedReply | null {
  let latest: SavedReply | null = null;
  for (const record of [
    stored.implement,
    ...listOf(stored, "repairs"),
    ...listOf(stored, "rereads"),
    ...listOf(stored, "continues"),
  ]) {
    const { reply, at, report } = objectOf(record) ?? {};
    const time = typeof at === "string" ? at : "";
    if (typeof reply !== "string" || (latest && time < latest.at)) continue;
    const structured = reportOf(report);
    if (reply || structured) latest = { reply, at: time, report: structured };
  }
  return latest;
}

interface ReviewGap {
  round: number;
  field: string;
  key?: string;
}
interface ReviewSummary {
  unresolved: Record<string, unknown>[] | null;
  review_gaps: ReviewGap[];
}

const unresolvedOf = (
  stored: Record<string, unknown>,
): ReviewSummary | Problem => {
  const reviews = listOf(stored, "reviews");
  const gaps: ReviewGap[] = [];
  const findings = new Map<
    string,
    {
      key: string;
      kind: string;
      location: unknown;
      problem: unknown;
      observations: unknown[];
    }
  >();
  const outside = new Map<string, Record<string, unknown>>();
  let required: Iterable<string> = [];

  for (const [index, value] of reviews.entries()) {
    const record = objectOf(value) ?? {};
    const round = index + 1;
    const gap = (field: string, key?: string) =>
      gaps.push({ round, field, key });
    if (record.round !== round) gap("round");
    if (!nonEmpty(record.tree)) gap("tree");
    if (!Array.isArray(record.required)) gap("required");
    const byKey = (field: string, entries: unknown[]) => {
      const map = new Map<string, Record<string, unknown> | null>();
      for (const entry of entries) {
        const item = objectOf(entry);
        if (!nonEmpty(item?.key)) {
          gap(field);
          continue;
        }
        if (map.has(item.key)) gap(field, item.key);
        map.set(item.key, map.has(item.key) ? null : item);
      }
      return map;
    };
    const active = effective(record);
    if (
      index &&
      objectOf(reviewHistory(stored, index).at(-1))?.issue_digest !==
        record.issue_digest
    ) {
      for (const [key, entry] of findings)
        if (entry.kind === "pending") findings.delete(key);
    }
    const next = byKey("required", active.required);
    if (record.panel !== undefined || record.panel_seal !== undefined) {
      const stages = listOf(objectOf(record.panel) ?? {}, "stages");
      const monitored = listOf(objectOf(record.panel) ?? {}, "monitored");
      const reports =
        (stages.at(-1) as Stage | undefined)?.cases ??
        (monitored.length ? [] : undefined);
      if (
        !Array.isArray(reports) ||
        (!reports.length && !monitored.length) ||
        reports.some(
          (report) =>
            !nonEmpty(report?.key) || !report.finding || !report.check,
        )
      ) {
        return {
          reason: "review-inconsistent",
          detail: "Missing assessment cases in review round " + round,
        };
      }
      for (const { key, finding, check, recheck } of reports) {
        if (active.waived.has(key)) {
          findings.delete(key);
          outside.delete(key);
          continue;
        }
        const kind = next.has(key)
          ? "required"
          : active.pending.some((entry) => entry.key === key)
            ? "pending"
            : check.treatment;
        const observations = [
          ...(findings.get(key)?.observations ?? []),
          { round, tree: record.tree, treatment: check },
        ];
        const entry = { ...finding, key, kind, observations };
        if (
          kind === "required" ||
          kind === "pending" ||
          key.startsWith(round + "-")
        )
          findings.set(key, entry);
        else findings.delete(key);
        const outsideMatches = recheck?.out_of_scope ?? check.out_of_scope;
        if (outsideMatches?.length)
          outside.set(key, {
            ...entry,
            kind: "out-of-scope",
            round,
            matches: outsideMatches,
          });
        else outside.delete(key);
      }
      required = next.keys();
      continue;
    }
    for (const value of listOf(record, "refreshed")) {
      const refreshed = objectOf(value);
      const key = String(refreshed?.key);
      const item = findings.get(key);
      if (!item) continue;
      if (
        active.waived.has(key) ||
        (!next.has(key) && !active.pending.some((entry) => entry.key === key))
      ) {
        findings.delete(key);
        outside.delete(key);
      } else {
        item.kind = next.has(key) ? "required" : "pending";
        item.observations.push({
          round,
          tree: record.tree,
          treatment: refreshed?.check,
        });
      }
    }
    const rechecks = byKey("rechecks", listOf(record, "rechecks"));
    const previous = SIDES.map((side) => {
      const field = `${side}.previous`;
      return {
        field,
        votes: byKey(field, listOf(objectOf(record[side]) ?? {}, "previous")),
      };
    });
    for (const key of required) {
      if (active.waived.has(key)) {
        findings.delete(key);
        outside.delete(key);
        continue;
      }
      const item = findings.get(key);
      if (!item) continue;
      const check = rechecks.get(key);
      item.observations.push({
        round,
        tree: record.tree,
        recheck: check ?? null,
        self: previous[0].votes.get(key) ?? null,
        independent: previous[1].votes.get(key) ?? null,
      });
      if (Array.isArray(check?.out_of_scope)) {
        if (check.out_of_scope.length)
          outside.set(key, {
            ...item,
            kind: "out-of-scope",
            round,
            matches: check.out_of_scope,
          });
        else outside.delete(key);
      }
      if (next.has(key)) continue;
      let closed = check?.state === "fixed";
      if (check === undefined || check?.state === "unrunnable") {
        closed = true;
        for (const { field, votes } of previous) {
          const vote = votes.get(key);
          if (vote?.state === "fixed" || vote?.state === "withdrawn") continue;
          closed = false;
          if (vote !== null) gap(field, key);
        }
      } else if (check && !closed) gap("rechecks", key);
      if (closed) findings.delete(key);
      else item.kind = "unconfirmed";
    }

    for (const side of SIDES) {
      const review = objectOf(record[side]) ?? {};
      const reported = listOf(review, "findings");
      const treatments = listOf(review, "treatments");
      if (!Array.isArray(review.findings)) gap(`${side}.findings`);
      if (treatments.length > reported.length) gap(`${side}.treatments`);
      for (const [position, entry] of reported.entries()) {
        const finding = objectOf(entry);
        const treated = objectOf(treatments[position]);
        const key = findingKey(round, side, position);
        if (active.waived.has(key)) continue;
        const treatment = treated?.treatment;
        const known = finding && nonEmpty(treatment);
        if (!known) gap(`${side}.${finding ? "treatments" : "findings"}`, key);
        const kind = next.has(key)
          ? "required"
          : active.pending.some((item) => item.key === key)
            ? "pending"
            : known
              ? treatment
              : "unconfirmed";
        const item = {
          key,
          kind,
          location: finding?.location,
          problem: finding?.problem,
          condition: finding?.condition,
          proof: finding?.proof,
          observations: [{ round, tree: record.tree, treatment: treated }],
        };
        findings.set(key, item);
        const matches = treated?.out_of_scope ?? next.get(key)?.out_of_scope;
        if (Array.isArray(matches) && matches.length)
          outside.set(key, { ...item, kind: "out-of-scope", round, matches });
      }
    }
    for (const [key, entry] of next) {
      if (findings.has(key)) continue;
      gap("findings", key);
      findings.set(key, {
        key,
        kind: "required",
        location: entry?.location,
        problem: entry?.problem,
        observations: [],
      });
    }
    required = next.keys();
  }
  return {
    unresolved: reviews.length
      ? [...findings.values(), ...outside.values()]
      : null,
    review_gaps: gaps,
  };
};

const checkEvidenceOf = (stored: Record<string, unknown>) => {
  const tree = currentReviewOf(stored)?.tree;
  const check = lastOf(stored, "checks");
  return {
    last_check: check,
    last_capture: lastOf(stored, "captures"),
    review_check: passedCheckFor(check, tree) ? "passed" : null,
  };
};

function lastCompleteLine(path: string) {
  const fd = openSync(path, "r");
  try {
    let position = fstatSync(fd).size;
    const parts: Buffer[] = [];
    while (position > 0) {
      const length = Math.min(position, 4096);
      position -= length;
      const chunk = Buffer.allocUnsafe(length);
      if (readSync(fd, chunk, 0, length, position) !== length) return null;
      const end = parts.length ? length : chunk.lastIndexOf(10);
      if (end < 0) continue;
      const start = chunk.subarray(0, end).lastIndexOf(10);
      parts.push(chunk.subarray(start + 1, end));
      if (start >= 0) break;
    }
    if (!parts.length) return null;
    return parts.length === 1
      ? parts[0].toString()
      : Buffer.concat(parts.reverse()).toString();
  } finally {
    closeSync(fd);
  }
}

const interruptedOf = (dir: string) => {
  if (existsSync(join(dir, "result.json"))) return null;
  try {
    const line = lastCompleteLine(join(dir, "progress.jsonl"));
    const progress = line && parseObject(line);
    if (!progress) return null;
    const { total_cost_usd, total_usage } = progress;
    if (typeof total_cost_usd === "number") return { total_cost_usd };
    const usage = objectOf(total_usage);
    return usage &&
      Object.keys(NO_USAGE).every((key) => typeof usage[key] === "number")
      ? { total_usage: usage }
      : null;
  } catch {
    return null;
  }
};

const runsOf = (root: string, runId?: string) => {
  const ids = readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && /^run-\d+-\d+-[a-zA-Z0-9]+$/.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort();
  const runs = [];
  for (const id of ids) {
    const result = objectOf(readJson(join(root, id, "result.json")));
    if (
      result?.action !== "run" ||
      !isProvider(result.provider) ||
      !listOf(result, "steps").length
    )
      continue;
    const { provider, usage, cost_usd } = result;
    runs.push(
      countsTokens(provider) ? { provider, usage } : { provider, cost_usd },
    );
  }
  const latest = ids.at(-1);
  return {
    latest_run: latest ? join(root, latest) : null,
    recorded_runs: runs.length ? runs : null,
    interrupted:
      runId && ids.includes(runId) ? interruptedOf(join(root, runId)) : null,
  };
};

const decisionFields = (worktree: string, stored: Record<string, unknown>) => {
  const last = lastOf(stored, "reviews");
  if (!last || currentReviewOf(stored)?.issue_digest !== stored.issue_digest)
    return {};
  if (repairAnswering(stored, last.round)) return {};
  const disputed = objectOf(objectOf(stored.trial)?.pending);
  const { required, pending } = disputed
    ? { required: [], pending: [disputed] }
    : effective(last);
  return required.length || pending.length
    ? {
        pending,
        decision_args: [
          "resume",
          worktree,
          "--decide",
          decisionTarget(worktree, stored, last),
        ],
      }
    : {};
};

export const inspect = ({ worktree, runId }: WorktreeCall): Result => {
  const prepared = preparedAt(worktree);
  if (!prepared) return stopped("inspect", notPrepared(worktree));
  const { stored, launch, launchPath } = prepared;
  const summary = unresolvedOf(stored);
  if ("reason" in summary)
    return stopped("inspect", summary, { reviews: stored.reviews });
  const reply = lastReplyOf(stored);
  const reviews = listOf(stored, "reviews");
  const last = objectOf(reviews.at(-1));
  return {
    action: "inspect",
    ok: true,
    launch_file: launchPath,
    repository: launch.repository,
    issue: launch.issue,
    branch: launch.branch,
    base: launch.base,
    worktree: prepared.gate.root,
    head: git(["rev-parse", "HEAD"], prepared.gate.root),
    last_publication: lastOf(stored, "publications"),
    verified: {
      self: objectOf(last?.self)?.verified ?? null,
      independent: objectOf(last?.independent)?.verified ?? null,
    },
    ...(last?.evidence || last?.decisions
      ? { required: effective(last).required }
      : {}),
    reviews: stored.reviews ?? null,
    improvements: [
      ...listOf(stored, "repairs").map((entry) => objectOf(entry)?.trial),
      stored.trial,
    ].filter(Boolean),
    ...summary,
    ...decisionFields(worktree, stored),
    ...parallelFields(stored),
    test_comparison: stored.test_comparison,
    implement_reply: objectOf(stored.implement)?.reply ?? null,
    latest_reply: reply?.reply ?? null,
    ...runsOf(prepared.gate.dir, runId),
    ...usageOf(prepared.gate.dir),
    ...stageTimingOf(prepared.gate.dir),
    ...checkEvidenceOf(stored),
    check_required: launch.check_required ?? false,
    no_publish: launch.no_publish ?? false,
    capture_script: join(prepared.gate.dir, "capture.ts"),
    report: reportFieldOf(reply),
    verdicts: reviews.map((review) => objectOf(review)?.verdict ?? null),
  };
};

const reportFieldOf = (
  entry: SavedReply | null,
): Record<string, string> | null => {
  if (entry === null) return null;
  const { reply } = entry;
  const report = entry.report ?? legacyReportOf(reply);
  return report === null
    ? { reply }
    : {
        cannot_reach: report.cannot_reach,
        better_approach: report.better_approach,
      };
};

const runProgress = (provider: Provider) => ({
  steps: [] as Record<string, unknown>[],
  provider,
  ...(countsTokens(provider) ? { usage: NO_USAGE } : {}),
  cost_usd: 0,
});

export const runFields = (
  call: WorktreeCall,
  stored = preparedAt(call.worktree)?.stored ?? {},
  progress = runProgress(
    recordedProviderOf(stored) ?? chosenProviderOf(call.provider),
  ),
): Record<string, unknown> => {
  const current = currentReviewOf(stored);
  return {
    verdict: current?.verdict ?? null,
    required: current?.required ?? [],
    ...decisionFields(call.worktree, stored),
    report: reportFieldOf(lastReplyOf(stored)),
    rounds: listOf(stored, "reviews").length,
    ...progress,
    ...parallelFields(stored),
    launch_file: launchFileOf(call.worktree),
  };
};

const MAX_STEPS = 20;

export const boundedNext = (
  next: Next,
  steps: readonly Record<string, unknown>[],
  worktree: string,
): Next => {
  if (next.kind !== "call") return next;
  if (steps.length >= MAX_STEPS) {
    const detail = `Stopped after ${MAX_STEPS} steps before ${next.action}.`;
    return {
      kind: "stop",
      reason: "step-limit",
      detail,
      next: guide("ask", "進捗と残作業を人に示し、続行の承認後だけ再開する。", [
        "resume",
        worktree,
      ]),
    };
  }
  const previous = steps.at(-1)?.action;
  if (next.action === previous) {
    const detail = `${next.action} succeeded without advancing launch.json, and the next step would call ${next.action} again.`;
    return {
      kind: "stop",
      reason: "no-progress",
      next: guide("report", "launch_file を示し、同じ操作を繰り返さない。"),
      detail,
    };
  }
  return next;
};

export const runRounds = async (
  call: WorktreeCall,
  progressPath?: string,
): Promise<Result> => {
  const { worktree, model, effort } = call;
  let prepared = preparedAt(worktree);
  if (
    prepared &&
    Object.keys(call.restrictions ?? {}).length &&
    !recordProblem(worktree, prepared.stored)
  ) {
    writeLaunch(prepared.launchPath, {
      ...prepared.stored,
      ...call.restrictions,
    });
    prepared = preparedAt(worktree);
  }
  const stored = prepared?.stored ?? {};
  const provider = providerOf(call, stored);
  if (typeof provider !== "string")
    return stopped("run", provider, runFields(call, stored));
  const childCall: ChildCall = { worktree, model, effort, provider };
  const progress = runProgress(provider);
  const reviewTotal = reviewTotalReader();
  const finish = (problem?: Problem): Result => {
    const fields = runFields(call, prepared?.stored ?? {}, progress);
    if (problem) return stopped("run", problem, fields);
    return { action: "run", ok: true, ...fields };
  };

  for (;;) {
    const next = boundedNext(
      nextOf(worktree, prepared, true),
      progress.steps,
      worktree,
    );
    if (next.kind === "done") return finish();
    if (next.kind === "stop") return finish(next);
    const { run, advanceOn } = stepsByAction[next.action];
    const result = await run(childCall);
    prepared = preparedAt(worktree);
    const failure = () =>
      finish({
        reason: String(result.reason),
        detail: String(result.detail),
        next: result.next,
      });
    if (
      next.action === "continue" &&
      result.reason === "check-failed" &&
      result.round === undefined
    )
      return failure();

    const step = stepOf(provider, next.action, result);
    progress.steps.push(step);
    progress.cost_usd += countOf(step.cost_usd);
    if (progress.usage) progress.usage = addUsage(progress.usage, step.usage);
    const total = progress.usage
      ? { total_usage: progress.usage }
      : { total_cost_usd: progress.cost_usd };
    const warning = prepared && warningOf(reviewTotal(prepared.gate.dir));
    const line = `${JSON.stringify({ ...step, ...total, ...(warning && { warning }) })}\n`;
    process.stderr.write(line);
    if (progressPath) {
      try {
        appendFileSync(progressPath, line);
      } catch (error) {
        return finish({ reason: "log-failed", detail: String(error) });
      }
    }
    if (!result.ok && !advanceOn.some((reason) => reason === result.reason))
      return failure();
  }
};
