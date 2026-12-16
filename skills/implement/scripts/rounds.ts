/// <reference types="node" />
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { checkDetailsOf } from "../../_lib/repository.ts";
import { compareTests } from "./compare-tests.ts";
import { currentHandoff, joinTests, pendingVerification, reservedTests, verify } from "./verification.ts";
import { randomUUID } from "node:crypto";
import { type Phase, recordUsage, usageOf, warningOf } from "./usage.ts";
import { dirname, join } from "node:path";
import { changedFiles, git, LAUNCH_FILE, readJson, treeHash } from "../../_lib/gate_record.ts";
import { agyConversationLost, agyReplyOf, runAgyOnce } from "./agy-child.ts";
import { type ChildOutcome, type ChildRun, GIVE_REPLY, runClaudeOnce } from "./claude-child.ts";
import { addUsage, codexReplyOf, countOf, eventsOf, maxUsage, NO_ROLLOUT, NO_USAGE, runCodexOnce, type Usage, usageSince } from "./codex-child.ts";
import { designGuide, agreedIssueOf, ASSESSED, type ChildCall, chosenProviderOf, commitAll, commitOntoOf, implementedAt, gateAt, type WorktreeState, holding, implementStateOf, type Launch, isProvider, lastOf, listOf, nonEmpty, notDoneOf, notPrepared, objectOf, oneLine, outputOf, parseObject, type Prepared, preparedAt, type Problem, type Provider, providerOf, recordedProviderOf, type Result, runQuiet, type Side, SIDES, guide, recoverWith, resumeWith, retryRead, retryCommit, stopped, uncommittedOf, type WorktreeCall, worktreeStateOf, writeLaunch } from "./launch-state.ts";
import { designRepairPrompt, capturedParagraph, captureFailedPrompt, continuePrompt, type IssueText, notAcceptedPrompt, checkFailedPrompt, commitMessageOf, promptFor, repairPrompt, reportOf, rereadPrompt, resumePrompt, REVIEW_TOOLS, reviewPrompts, ROLES, STATES } from "./prompts.ts";
import { checkCommandOf, checkFailure, checkRecordProblem, checkTurn, failedCheckOf, passedCheckFor } from "./check.ts";
import { screenName } from "./design-plan.ts";
import { capture, captureScript, captureStateOf, designFixes } from "./capture.ts";
import { type Found, scopeOf } from "./scope.ts";
import { citedTextOf, investigationsOf } from "../../_lib/issue.ts";
import { basisOf, type Finding, findingsOf, treat, type Treated } from "./treatments.ts";
import { type Recheck, recheckAll, rerunByProof, suppressionOf } from "./rechecks.ts";

const CHILD_TIMEOUT_MS = 3_600_000;

const agreedTextOf = (launch: Launch, worktree: string, purpose?: "start" | "inspect"): IssueText | Problem => {
  const agreed = agreedIssueOf(launch, worktree, purpose);
  if (!("found" in agreed)) return agreed;
  const { title, body, comments } = agreed.found;
  if (typeof body !== "string") return { reason: "issue-unreadable", next: retryRead, detail: "Missing Issue body." };
  const text = { title, body, design: Boolean(launch.design) };
  if (purpose !== "start") return text;
  if (!Array.isArray(comments)) return { reason: "issue-unreadable", next: retryRead, detail: "Missing Issue comments." };
  try {
    return { ...text, investigations: investigationsOf(title, body, comments) };
  } catch (error) {
    return { reason: "issue-unreadable", next: retryRead, detail: String(error) };
  }
};

const restack = (worktree: string, stored: Record<string, unknown>, launch: Launch): WorktreeState | Problem => {
  const read = () => worktreeStateOf(worktree, stored, launch);
  const state = read();
  if (state.done || !state.restackOnto) return state;
  const onto = state.restackOnto;
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return issueText;
  const reset = runQuiet("git", ["reset", "--soft", onto], worktree);
  if (reset.status !== 0) return { reason: "commit-failed", next: retryCommit(worktree), detail: outputOf(reset) };
  if (runQuiet("git", ["diff", "--cached", "--quiet"], worktree).status === 0) return read();
  const committed = runQuiet("git", ["commit", "-m", commitMessageOf(launch.issue, issueText.title)], worktree);
  return committed.status === 0 ? read() : { reason: "commit-failed", next: retryCommit(worktree), detail: outputOf(committed) };
};

interface Settled {
  checks: Record<string, unknown>;
  problem: Problem | null;
}

const settleTurn = async (
  worktree: string, { gate, stored, launch }: Prepared, title: string, action: "implement" | ResumedRound["action"],
): Promise<Settled> => {
  const check = await checkTurn(worktree, gate.root, stored);
  if (check?.outcome === "failed") check.action = action;
  const checks = check === null ? {} : { checks: [...listOf(stored, "checks"), check] };
  const latest = check ?? failedCheckOf(stored);
  if (latest?.outcome === "failed") return { checks, problem: checkFailure(worktree, latest, action !== "continue" && check !== null && checkCommandOf(worktree) !== null) };
  const changes = uncommittedOf(worktree);
  if (typeof changes === "string" && changes !== "") {
    const problem = commitAll(worktree, commitOntoOf(stored, launch), commitMessageOf(launch.issue, title));
    if (problem) return { checks, problem };
  }
  const state = restack(worktree, stored, launch);
  return { checks, problem: "reason" in state ? state : notDoneOf(worktree, state, action !== "continue") };
};

const issueChange = (launch: Launch, worktree: string, purpose?: "inspect"): Problem | null => {
  const agreed = agreedTextOf(launch, worktree, purpose);
  return "reason" in agreed ? agreed : null;
};

const alreadyImplemented = (worktree: string): string =>
  `The implementing session of ${worktree} has finished.`;

type Outcome = ChildOutcome & { provider: Provider; reply: Record<string, unknown> | string };

const NO_SESSION: Record<Exclude<Provider, "agy">, string> = { claude: "No conversation found with session ID", codex: NO_ROLLOUT };

const COMMAND: Record<Provider, string> = { claude: "claude -p", codex: "codex exec", agy: "agy" };

const noSessionOf = (outcome: Outcome, expectedId: string): boolean =>
  outcome.provider === "agy"
    ? agyConversationLost(outcome, expectedId)
    : outcome.code !== 0 && outcome.stderr.includes(NO_SESSION[outcome.provider]);

const countsTokens = (provider: Provider): provider is Exclude<Provider, "claude"> => provider !== "claude";

const tailOf = (outcome: ChildOutcome): string => oneLine(outcome.stderr.split("\n").slice(-3).join(" "));

const failureOf = (outcome: Outcome): string | null => {
  const command = COMMAND[outcome.provider];
  if (outcome.sessionError !== undefined) return `${outcome.sessionError}. launch.ts ended ${command}.`;
  if (outcome.timedOut) return `${command} was ended at its ${CHILD_TIMEOUT_MS} ms limit. ${tailOf(outcome)}`;
  if (outcome.code !== 0) return `${command} exited ${outcome.code}. ${tailOf(outcome)}`;
  return null;
};

const replyOf = (outcome: Outcome) => failureOf(outcome) ?? outcome.reply;

const claudeReplyOf = (outcome: ChildOutcome, everyTurn = false): Record<string, unknown> | string => {
  if (!everyTurn) return parseObject(outcome.stdout) ?? `claude -p printed no JSON object. ${tailOf(outcome)}`;
  const turns = eventsOf(outcome.stdout).filter(event => event.type === "result");
  if (turns.length === 0) return `claude -p printed no result event. ${tailOf(outcome)}`;
  const said = turns.map((turn) => turn.result).filter(nonEmpty);
  return { ...turns.at(-1), result: said.map((text) => text.trim()).join("\n\n") };
};

const sessionReplyOf = (outcome: Outcome): (Record<string, unknown> & { session_id: string }) | string => {
  const reply = replyOf(outcome);
  if (typeof reply === "string") return reply;
  if (typeof reply.session_id !== "string") return "the JSON claude -p printed has no session_id string.";
  return reply as Record<string, unknown> & { session_id: string };
};

const spentOf = (provider: Provider, reply: Record<string, unknown>) =>
  countsTokens(provider) ? { usage: reply.usage } : { cost_usd: reply.total_cost_usd };

const recordedUsageOf = (provider: Provider, reply: Record<string, unknown>) =>
  countsTokens(provider) ? { usage: reply.usage } : {};

const sinceBaseline = <T extends Record<string, unknown>>(provider: Provider, reply: T, baseline: Usage): T =>
  countsTokens(provider) ? { ...reply, usage: usageSince(reply.usage, baseline) } : reply;

const baselineOf = (stored: Record<string, unknown>, thread: unknown): Usage =>
  typeof thread === "string" ? addUsage(NO_USAGE, objectOf(stored.thread_usage)?.[thread]) : NO_USAGE;

const latestThreadUsage = (launchPath: string): Record<string, unknown> => {
  const threads = objectOf(readJson(launchPath))?.thread_usage;
  return threads === undefined ? {} : { thread_usage: threads };
};

const shownOf = (provider: Provider, reply: Record<string, unknown>) => ({
  result: reply.result,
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

type Implemented = Prepared & { implemented: string; child: ChildCall };

const childAt = (call: WorktreeCall): Implemented | Problem => {
  const prepared = implementedAt(call.worktree);
  if ("reason" in prepared) return prepared;
  const provider = providerOf(call, prepared.stored);
  return typeof provider === "string" ? { ...prepared, child: { ...call, provider } } : provider;
};

const noteThreadUsage = (launchPath: string, current: Record<string, unknown> | null, reply: Record<string, unknown>): void => {
  if (current === null) return;
  const threads = objectOf(current.thread_usage) ?? {};
  const thread = String(reply.session_id);
  writeLaunch(launchPath, { ...current, thread_usage: { ...threads, [thread]: maxUsage(addUsage(NO_USAGE, threads[thread]), reply.usage) } });
};

const runChild = async (provider: Provider, run: ChildRun, launchPath: string, phase: Phase): Promise<Outcome> => {
  const once = { claude: runClaudeOnce, codex: runCodexOnce, agy: runAgyOnce }[provider];
  const outcome = await once({ ...run, onStart: (pid) => holding?.started(pid) });
  holding?.ended();
  const root = dirname(launchPath);
  if (!countsTokens(provider)) {
    const reply = claudeReplyOf(outcome, run.everyTurn);
    const data = typeof reply === "string" ? {} : reply;
    recordUsage(root, phase, provider, {
      session_id: data.session_id,
      duration_ms: typeof data.duration_ms === "number" ? data.duration_ms : outcome.durationMs,
      output_tokens: objectOf(data.usage)?.output_tokens,
      cost_usd: data.total_cost_usd,
    });
    return { ...outcome, provider, reply };
  }
  const events = eventsOf(outcome.stdout);
  const parsed = provider === "agy" ? agyReplyOf(events, run.schema !== undefined) : codexReplyOf(events);
  const session = typeof parsed === "string" ? run.resume : parsed.session_id;
  const stored = objectOf(readJson(launchPath));
  const baseline = baselineOf(stored ?? {}, run.fork ? run.resume : session);
  const event = provider === "agy" ? objectOf(events.findLast(e => e.event === "result")?.result) : events.findLast(e => e.type === "turn.completed");
  recordUsage(root, phase, provider, {
    session_id: session,
    baseline: baseline.output_tokens,
    duration_ms: outcome.durationMs,
    output_tokens: objectOf(event?.usage)?.output_tokens,
    cost_usd: event?.total_cost_usd,
  });
  if (typeof parsed !== "string") noteThreadUsage(launchPath, stored, parsed);
  const reply = typeof parsed === "string" ? `${parsed} ${tailOf(outcome)}` : { ...parsed, duration_ms: outcome.durationMs };
  return { ...outcome, provider, reply };
};

const implementingRun = ({ worktree, model, effort }: WorktreeCall) =>
  ({ model, effort, schema: undefined, cwd: worktree, timeoutMs: CHILD_TIMEOUT_MS, everyTurn: true });

const resumeImplementing = (call: ChildCall, prompt: string, resume: string, launchPath: string, phase: Phase): Promise<Outcome> =>
  runChild(call.provider, { ...implementingRun(call), prompt, resume }, launchPath, phase);

const verifyBeforeWork = async (prepared: Prepared, call: ChildCall, body: string) => {
  if (prepared.stored.verification === undefined) return null;
  const problem = await verify(prepared, body, async (cwd, prompt) => {
    const reply = sessionReplyOf(await runChild(call.provider, { ...implementingRun(call), cwd, prompt }, prepared.launchPath, { action: "verification", round: 1 }));
    return typeof reply === "string" ? reply : { session_id: reply.session_id, result: reply.result };
  });
  return issueChange(prepared.launch, prepared.gate.root) ?? problem;
};

const integrate = (prepared: Prepared, session: unknown) => prepared.stored.verification === undefined ? null :
  issueChange(prepared.launch, prepared.gate.root) ?? joinTests(prepared, session);

const comparisonOf = async ({ gate, stored, launch }: Prepared, tree: string | null) => {
  const paths = objectOf(stored.verification)?.paths;
  return Array.isArray(paths) ? { test_comparison: await compareTests(gate.root, launch.base, tree, paths.filter(nonEmpty)) } : {};
};

export const implement = async (given: WorktreeCall): Promise<Result> => {
  const { worktree, fresh } = given;
  const stop = stopped.bind(null, "implement");

  const prepared = preparedAt(worktree);
  if (prepared === null) return stop(notPrepared(worktree));
  const { gate, launchPath, stored, launch } = prepared;
  const provider = fresh ? chosenProviderOf(given.provider) : providerOf(given, stored);
  if (typeof provider !== "string") return stop(provider);
  const call: ChildCall = { ...given, provider };
  const state = implementStateOf(stored);
  if (state === "finished" && !fresh) return stop({ reason: "already-implemented", next: recoverWith(worktree, "fresh", "人が実装・レビュー記録の破棄を選んだ場合だけ新しく始める。"), detail: alreadyImplemented(worktree) });
  const issueText = agreedTextOf(launch, worktree, "start");
  if ("reason" in issueText) return stop(issueText);

  const verification = await verifyBeforeWork(prepared, call, issueText.body);
  if (verification) return stop(verification);

  const startNew = async (): Promise<ImplementChild> => {
    const { recorded_runs, publications } = stored;
    const started = { issue_digest: launch.issue_digest, agreement_generation: stored.agreement_generation, started_at: new Date().toISOString() };
    const recordOn = (session_id?: string) => ({ ...launch, design_digest: stored.design_digest, design_fixes: stored.design_fixes, agreement_generation: stored.agreement_generation, verification: stored.verification, recorded_runs, publications, provider, implement: { session_id, ...started } });
    const sessionId = provider === "claude" ? randomUUID() : undefined;
    const base = recordOn(sessionId);
    writeLaunch(launchPath, base);
    const onSession = sessionId === undefined ? (id: string) => writeLaunch(launchPath, recordOn(id)) : undefined;
    const prompt = promptFor(launch.issue, launch.repository, issueText) + reservedTests(stored);
    const outcome = await runChild(provider, { ...implementingRun(call), prompt, sessionId, onSession }, launchPath, { action: "implement", round: 1 });
    return { outcome, resumed: false, issueDigest: launch.issue_digest, base, baseline: NO_USAGE };
  };
  const resume = async (): Promise<ImplementChild> => {
    const earlier = objectOf(stored.implement) ?? {};
    const prompt = resumePrompt(launch.issue, launch.repository, issueText, launch.base) + reservedTests(stored);
    const baseline = baselineOf(stored, earlier.session_id);
    const outcome = await resumeImplementing(call, prompt, earlier.session_id as string, launchPath, { action: "implement", round: 1 });
    return noSessionOf(outcome, earlier.session_id as string) ? startNew() : { outcome, resumed: true, issueDigest: earlier.issue_digest, base: stored, baseline };
  };
  const complete = async () => {
    const earlier = objectOf(stored.implement);
    const pending = objectOf(earlier?.pending);
    if (!fresh && pending && earlier?.agreement_generation === stored.agreement_generation && earlier?.issue_digest === launch.issue_digest && nonEmpty(pending.session_id) && pending.session_id === earlier.session_id) {
      return { base: stored, resumed: true, issueDigest: earlier.issue_digest, reply: pending };
    }
    const child = state === "unfinished" && !fresh ? await resume() : await startNew();
    const replied = sessionReplyOf(child.outcome);
    if (typeof replied === "string") return replied;
    const reply = sinceBaseline(provider, replied, child.baseline);
    if (stored.verification) {
      writeLaunch(launchPath, { ...child.base, ...latestThreadUsage(launchPath), implement: {
        ...objectOf(child.base.implement), agreement_generation: stored.agreement_generation, session_id: reply.session_id, pending: reply,
      } });
    }
    return { ...child, reply };
  };
  const child = await complete();
  if (typeof child === "string") return stop({ reason: "child-failed", detail: child });
  const { reply } = child;
  const conflict = integrate(prepared, reply.session_id);
  if (conflict) return stop(conflict);

  const { checks, problem: unsettled } = await settleTurn(worktree, { ...prepared, stored: child.base }, issueText.title, "implement");
  const tree = treeHash(gate.root);
  const finished = {
    session_id: reply.session_id,
    tree,
    issue_digest: child.issueDigest,
    agreement_generation: stored.agreement_generation,
    reply: typeof reply.result === "string" ? reply.result : "",
    ...recordedUsageOf(provider, reply),
    at: new Date().toISOString(),
  };
  writeLaunch(launchPath, { ...child.base, ...await comparisonOf(prepared, tree), ...checks, ...latestThreadUsage(launchPath), implement: finished });
  const shown = { session_id: reply.session_id, tree, ...shownOf(provider, reply), ...(child.resumed ? { resumed: true } : {}) };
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
  assessments?: unknown;
  documents?: unknown;
  handoff?: unknown;
}

type TreatedReview = Review & { treatments: Treated[] };

type HoldsDocument = (path: string) => boolean;

type Unaccepted = { unaccepted: string | null };

const verdictOf = (rejected: boolean): Verdict => (rejected ? "rejected" : "accepted");

const quoted = (values: readonly unknown[]): string => values.map((value) => `\`${String(value)}\``).join(", ");

const repeatedIn = (values: readonly unknown[]) => {
  const seen = new Set<unknown>();
  const repeated = new Set<unknown>();
  for (const value of values) (seen.has(value) ? repeated : seen).add(value);
  return [...repeated];
};

const PREVIOUS_UNSHAPED = "`previous` must be an array whose every element has a string `key` and a `state` of fixed, open, or withdrawn.";

const previousOf = (value: unknown, keys: readonly string[]): Record<string, unknown>[] | string => {
  if (!Array.isArray(value)) return PREVIOUS_UNSHAPED;
  const judged = value.map(objectOf);
  const named = judged.map((judgment) => judgment?.key);
  const shaped = judged.every((judgment) => typeof judgment?.key === "string" && STATES.includes(judgment.state));
  if (!shaped) return PREVIOUS_UNSHAPED;
  const names = new Set(named);
  const missing = keys.filter(key => !names.has(key));
  if (named.length === keys.length && names.size === named.length && !missing.length) return judged as Record<string, unknown>[];
  const unknown = [...names.difference(new Set(keys))];
  const repeated = repeatedIn(named);
  const parts = [
    ...(missing.length > 0 ? [`it misses ${quoted(missing)}`] : []),
    ...(unknown.length > 0 ? [`it names ${quoted(unknown)}, which the earlier round did not report`] : []),
    ...(repeated.length > 0 ? [`it judges ${quoted(repeated)} more than once`] : []),
  ];
  return `\`previous\` must judge each earlier key exactly once, but ${parts.length > 0 ? parts.join(", and ") : "it does not"}.`;
};

const assessmentsUnaccepted = (value: unknown): string | null => {
  const assessments = objectOf(value);
  if (assessments === null) return `\`assessments\` must be an object with a non-blank string in ${quoted(ASSESSED)}.`;
  const blank = ASSESSED.filter((name) => !nonEmpty(assessments[name]));
  return blank.length === 0 ? null : `\`assessments\` must have a non-blank string in ${quoted(blank)}.`;
};

const regularFileIn = (root: string, tree: string, path: string): boolean => {
  const listed = git(["ls-tree", "-z", tree, "--", path], root);
  const [entry, end, extra] = (listed ?? "").split("\0");
  return end === "" && extra === undefined && /^100(?:644|755) /.test(entry) && entry.slice(entry.indexOf("\t") + 1) === path;
};

const DOCUMENTS_UNSHAPED =
  "`documents` must be an array whose every element is an object with a string `path`, a `role` of current, historical, or proposal, and a non-blank `reason`.";

const documentsUnaccepted = (value: unknown, holds: HoldsDocument): string | null => {
  if (!Array.isArray(value)) return DOCUMENTS_UNSHAPED;
  const documents = value.map(objectOf);
  const shaped = documents.every((document) => typeof document?.path === "string" && ROLES.includes(document.role) && nonEmpty(document.reason));
  if (!shaped) return DOCUMENTS_UNSHAPED;
  const paths = documents.map((document) => document?.path as string);
  const outside = [...new Set(paths.filter((path) => !holds(path)))];
  if (outside.length > 0) {
    return `\`documents\` lists ${quoted(outside)}, which is not a regular file of this repository in this worktree as \`git ls-files\` prints it; name such a file in \`assessments.documentation\` instead.`;
  }
  const repeated = repeatedIn(paths);
  return repeated.length === 0 ? null : `\`documents\` lists ${quoted(repeated)} more than once; list each path once.`;
};

const handoffUnaccepted = (value: unknown): string | null =>
  Array.isArray(value) && value.every(nonEmpty) ? null : "`handoff` must be an array of non-blank strings.";

export const publishedUnaccepted = ({ assessments, documents, handoff }: Record<string, unknown>, holds: HoldsDocument): string | null =>
  assessmentsUnaccepted(assessments) ?? documentsUnaccepted(documents, holds) ?? handoffUnaccepted(handoff);

const reviewOf = (
  provider: Provider, reply: Record<string, unknown>, keys: readonly string[] | null, published: HoldsDocument | null, body: string,
): Review | Unaccepted => {
  const output = objectOf(reply.structured_output);
  if (!output) return { unaccepted: null };
  const findings = findingsOf(output.findings, body);
  if ("unaccepted" in findings) return findings;
  const previous = keys === null ? [] : previousOf(output.previous, keys);
  if (typeof previous === "string") return { unaccepted: previous };
  const unaccepted = published === null ? null : publishedUnaccepted(output, published);
  if (unaccepted !== null) return { unaccepted };
  const publishedFields = published === null ? {} : { assessments: output.assessments, documents: output.documents, handoff: output.handoff };
  return {
    findings,
    previous,
    verified: output.verified,
    session_id: reply.session_id,
    ...spentOf(provider, reply),
    duration_ms: reply.duration_ms,
    ...publishedFields,
  };
};

const FINDINGS_SHAPE =
  "its structured_output is not an object whose findings array has, in every element, a quote that is empty or a line the Issue lets the review cite, and a proof whose kind is none, test, or ast-grep with the path, content, and rule that kind asks for";

const unshapedOf = (keys: readonly string[] | null, published: HoldsDocument | null): string => {
  const shape =
    keys === null ? FINDINGS_SHAPE : `${FINDINGS_SHAPE}, and whose previous array judges each earlier key exactly once as fixed, open, or withdrawn`;
  return published === null ? shape : `${shape} and whose assessments, documents, and handoff are as the prompt asks`;
};

interface ReviewCall {
  phase: Phase;
  keys: readonly string[] | null;
  published: HoldsDocument | null;
  body: string;
  launchPath: string;
  baseline: Usage;
}

const runReview = async (provider: Provider, run: ChildRun, { keys, published, body, launchPath, baseline, phase }: ReviewCall): Promise<Review | string> => {
  const unshaped = unshapedOf(keys, published);
  const firstReply = replyOf(await runChild(provider, run, launchPath, phase));
  if (typeof firstReply === "string") return firstReply;
  const first = sinceBaseline(provider, firstReply, baseline);
  const review = reviewOf(provider, first, keys, published, body);
  if (!("unaccepted" in review)) return review;
  if (!nonEmpty(first.session_id)) return `${unshaped}, and the JSON has no session_id to ask again in.`;
  const prompt = review.unaccepted === null ? GIVE_REPLY : notAcceptedPrompt(review.unaccepted);
  const again = replyOf(await runChild(provider, { ...run, prompt, resume: first.session_id, fork: undefined }, launchPath, phase));
  if (typeof again === "string") return `${unshaped}; asked once more, ${again}`;
  const answered = reviewOf(provider, sinceBaseline(provider, again, baseline), keys, published, body);
  if ("unaccepted" in answered) return `${unshaped}, also after asking once more.${answered.unaccepted === null ? "" : ` ${answered.unaccepted}`}`;
  return answered;
};

const recordOf = ({ session_id, findings, treatments, previous, verified, assessments, documents, handoff, usage }: TreatedReview) =>
  ({ session_id, findings, treatments, previous, verified, assessments, documents, handoff, usage });

const repairAnswering = (stored: Record<string, unknown>, reviewRound: unknown): Record<string, unknown> | null => {
  const last = lastOf(stored, "repairs");
  return last !== null && last.review_round === reviewRound ? last : null;
};

const repairReplyTo = (stored: Record<string, unknown>, reviewRound: unknown): string | null => {
  const reply = repairAnswering(stored, reviewRound)?.reply;
  if (typeof reply !== "string") return null;
  const toReview = reportOf(reply)?.outside ?? reply;
  return toReview !== "" ? toReview : null;
};

const findingKey = (round: number, side: Side, index: number) => `${round}-${side}-${index + 1}`;

const requiredAfter = (
  round: number, earlier: Record<string, unknown>[], settled: ReadonlyMap<unknown, Recheck[]>, reviews: Record<Side, TreatedReview>,
) => {
  const open = new Map<unknown, { side: Side; reason: unknown }[]>();
  for (const side of SIDES) {
    for (const { key, state, reason } of reviews[side].previous) {
      if (state === "open") open.getOrInsertComputed(key, () => []).push({ side, reason });
    }
  }
  const carried = earlier.flatMap((entry): Record<string, unknown>[] => {
    const rechecked = settled.get(entry.key)?.[0];
    if (rechecked !== undefined) {
      if (rechecked.state !== "open") return [];
      const { in_scope, out_of_scope } = rechecked;
      const scoped = in_scope === undefined ? {} : { in_scope, out_of_scope };
      return [{ ...entry, reopened: [{ side: "launch", reason: rechecked.reason }], ...scoped }];
    }
    const reopened = open.get(entry.key);
    return reopened ? [{ ...entry, reopened }] : [];
  });
  const reported = SIDES.flatMap((side) =>
    reviews[side].findings.flatMap(({ location, condition, problem, action, quote, proof }, index) => {
      const { treatment, current, base, in_scope, out_of_scope } = reviews[side].treatments[index];
      const basis = basisOf(treatment);
      if (basis === null) return [];
      const key = findingKey(round, side, index);
      const scoped = basis === "in-scope" ? { in_scope, out_of_scope } : {};
      return [{ key, side, location, condition, problem, action, reopened: [], basis, quote, proof, current, base, ...scoped }];
    }),
  );
  return [...carried, ...reported];
};

const headOf = (root: string): string | null => {
  const result = git(["rev-parse", "HEAD", "--symbolic-full-name", "HEAD", "--"], root);
  const match = result?.match(/^([0-9a-f]{40}|[0-9a-f]{64})\n(HEAD|refs\/[^\n]+)\n--$/);
  if (!match) return null;
  const [, commit, branch] = match;
  return `${commit} on ${branch === "HEAD" ? "a detached HEAD" : branch}`;
};

const verifyChange = (worktree: string) => guide("verify", "意図した変更なら再開する。出所が不明なら人に示す。", ["resume", worktree]);

export const review = async (call: WorktreeCall): Promise<Result> => {
  const { worktree, model, effort } = call;
  const stop = stopped.bind(null, "review");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const { gate, launchPath, stored, launch, implemented, child: { provider } } = prepared;
  const notDone = notDoneOf(worktree, worktreeStateOf(worktree, stored, launch));
  if (notDone !== null) return stop(notDone);
  const head = headOf(gate.root);
  const unreadable = { reason: "worktree-unreadable", next: retryRead, detail: `Cannot read HEAD of ${worktree}.` };
  if (!head) return stop(unreadable);
  const tree = treeHash(gate.root);
  if (tree === null) return stop({ reason: "capture-unavailable", detail: `The working tree of ${worktree} has no tree id.` });
  const headMoved = (): Problem | null => {
    const after = headOf(gate.root);
    if (!after) return unreadable;
    if (head === after) return null;
    const reflog = git(["reflog", "-5", "--format=%h %gs", "HEAD"], gate.root)?.split("\n") ?? null;
    const diagnostic = { before: head, after, reflog, changed_files: changedFiles(gate.root, tree, treeHash(gate.root)) };
    return { reason: "head-moved", diagnostic, next: guide("ask", "復元や再開は人の判断を待つ。"), detail: `The worktree's HEAD was ${head} before the reviews and ${after} after them.` };
  };
  const conflict = joinTests(prepared, implemented, true);
  if (conflict) return stop(conflict);
  if (stored.verification && !passedCheckFor(lastOf(stored, "checks"), tree) &&
      (launch.check_required || checkCommandOf(worktree) || checkDetailsOf(worktree, launch.base).command)) {
    return stop({ reason: "check-unverified", detail: "The integrated tree needs a passing check before review.", next: recoverWith(worktree, "continue", "合流後の検査を確認する。") });
  }
  const treeChanged = (what: string): Problem | null => {
    const after = treeHash(gate.root);
    return after === tree ? null : { reason: "tree-changed", diagnostic: { changed_files: changedFiles(gate.root, tree, after) }, next: verifyChange(worktree), detail: `The working tree was ${tree} before the reviews and ${after} after ${what}.` };
  };
  const state = captureStateOf(prepared, tree);
  if (state.decision === "execute") return stop({ reason: "not-captured", next: resumeWith(worktree), detail: `Capture ${tree} before review.` });
  let captured;
  if (state.decision === "reused") {
    const { output, names } = state.media;
    const script = captureScript(gate.dir, launch);
    captured = launch.design
      ? capturedParagraph(output + "-design", launch.design.map(screenName), script)
      : capturedParagraph(output, names, script);
  }
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText);
  const earlier = listOf(stored, "reviews");
  const round = earlier.length + 1;
  const last = currentReviewOf(stored);
  const required = (last?.required ?? []).map((entry) => objectOf(entry) ?? {});
  if (required.length > 0) {
    const suppressed = suppressionOf(gate.root, last?.tree, tree);
    if (suppressed !== null) return stop(suppressed);
  }
  let found: Promise<Found> | null = null;
  const scope = () => (found ??= scopeOf(gate.root, launch.base, tree));
  const rerun = await recheckAll(gate.root, tree, rerunByProof(required, last?.issue_digest !== launch.issue_digest), scope);
  const changedByRechecks = headMoved() ?? treeChanged("the proofs ran again");
  if (changedByRechecks !== null) return stop(changedByRechecks, { rechecks: rerun });
  const settled = rerun.filter((recheck) => recheck.state !== "unrunnable");
  const settledByKey = Map.groupBy<unknown, Recheck>(settled, result => result.key);
  const judged = required.filter(entry => !settledByKey.has(entry.key));
  const reply = required.length === 0 ? null : repairReplyTo(stored, last?.round);
  const requiredByKey = Map.groupBy(required, entry => entry.key);
  const rechecked = settled.map(({ key, state }) => ({ ...requiredByKey.get(key)?.[0], state }));
  const checkPassed = passedCheckFor(lastOf(stored, "checks"), tree);
  const { keys, self: selfReview, independent: independentReview } = reviewPrompts(launch, issueText, { checkPassed, captured, judged, rechecked, reply });
  const common = { model, effort, cwd: worktree, timeoutMs: CHILD_TIMEOUT_MS, tools: REVIEW_TOOLS };
  const { body } = issueText;
  const [self, independent] = await Promise.all([
    runReview(
      provider,
      { ...common, ...selfReview, resume: implemented, fork: true },
      { phase: { action: "review", round, side: "self" }, keys, published: null, body, launchPath, baseline: baselineOf(stored, implemented) },
    ),
    runReview(
      provider,
      { ...common, ...independentReview },
      { phase: { action: "review", round, side: "independent" }, keys, published: path => regularFileIn(gate.root, tree, path), body, launchPath, baseline: NO_USAGE },
    ),
  ]);
  const results = Object.entries({ self, independent });
  const readable = Object.fromEntries(results.filter(([, result]) => typeof result !== "string"));
  const moved = headMoved();
  if (moved !== null) return stop(moved, { reviews: readable });
  if (typeof self === "string" || typeof independent === "string") {
    const failures = results.flatMap(([side, why]) => (typeof why === "string" ? [`The ${side} review gave no readable result: ${why}`] : []));
    return stop({ reason: "review-failed", detail: failures.join(" ") }, { reviews: readable });
  }
  const changedAfter = treeChanged("them") ?? issueChange(launch, worktree);
  if (changedAfter !== null) return stop(changedAfter, { reviews: readable });

  const withTreatments = async (review: Review): Promise<TreatedReview> => ({
    ...review,
    treatments: await Array.fromAsync(review.findings, finding => treat(gate.root, tree, launch.base, body, finding, scope)),
  });
  const reviews = { self: await withTreatments(self), independent: await withTreatments(independent) };
  const changedByProofs = headMoved() ?? treeChanged("the proofs ran");
  if (changedByProofs !== null) return stop(changedByProofs, { reviews });

  const nextRequired = requiredAfter(round, required, settledByKey, reviews);
  const verdict = verdictOf(nextRequired.length > 0);
  const record = {
    round,
    tree,
    ...(checkPassed ? { review_check: "passed" } : {}),
    ...(state.decision === "reused" ? { capture: state.passed.n } : {}),
    issue_digest: launch.issue_digest,
    agreement_generation: stored.agreement_generation,
    at: new Date().toISOString(),
    verdict,
    required: nextRequired,
    rechecks: rerun,
    self: recordOf(reviews.self),
    independent: recordOf(reviews.independent),
  };
  writeLaunch(launchPath, { ...stored, ...latestThreadUsage(launchPath), reviews: [...earlier, record] });
  return { action: "review", ok: true, round, tree, verdict, required: nextRequired, rechecks: rerun, reviews };
};

const repairLine = (entry: unknown): string => {
  const { key, side, location, condition, problem, action, reopened, basis, quote, proof, in_scope } = objectOf(entry) ?? {};
  return JSON.stringify({ key, side, location, condition, problem, action, reopened, basis, quote, proof, in_scope });
};

type ResumedRound =
  | { action: "repair"; reviewRound: unknown }
  | { action: "reread" }
  | { action: "continue"; failed?: Record<string, unknown> };

const resumeRound = async (
  prepared: Implemented, prompt: string, before: string | null, title: string, round: ResumedRound,
): Promise<Result> => {
  const { action } = round;
  const { gate, stored, launch, launchPath, implemented, child: call } = prepared;
  const baseline = baselineOf(stored, implemented);
  const key = `${action}s`;
  const earlier = listOf(stored, key);
  const pending = action === "reread" ? objectOf(stored.pending_reread) : null;
  const saved = pending && pending.base === launch.base && pending.issue_digest === launch.issue_digest &&
    pending.agreement_generation === stored.agreement_generation && pending.implemented === implemented
    ? objectOf(pending.reply) : null;
  let reply: Record<string, unknown>;
  if (saved && nonEmpty(saved.session_id)) {
    reply = saved;
    if (nonEmpty(pending?.before)) before = pending.before;
  } else {
    const replied = sessionReplyOf(await resumeImplementing(call, prompt, implemented, launchPath, { action, round: earlier.length + 1 }));
    if (typeof replied === "string") return stopped(action, { reason: "child-failed", detail: replied });
    reply = sinceBaseline(call.provider, replied, baseline);
    if (action === "reread" && stored.verification) {
      const current = currentHandoff(prepared);
      if (!current) return stopped(action, { reason: "verification-failed", detail: "Verification handoff changed during reread." });
      const pending_reread = { base: launch.base, issue_digest: launch.issue_digest, agreement_generation: stored.agreement_generation, implemented, before, reply };
      writeLaunch(launchPath, { ...current, pending_reread });
      Object.assign(stored, current, { pending_reread });
    }
  }

  if (action === "reread") {
    const conflict = integrate(prepared, reply.session_id);
    if (conflict) return stopped(action, conflict);
  }
  const { checks, problem } = await settleTurn(call.worktree, prepared, title, action);
  const tree = treeHash(gate.root);
  const record = {
    round: earlier.length + 1,
    ...(round.action === "repair" ? { review_round: round.reviewRound } : {}),
    session_id: reply.session_id,
    tree,
    changed: tree !== before,
    ...(action === "reread" ? { issue_digest: launch.issue_digest, agreement_generation: stored.agreement_generation } : {}),
    ...(round.action === "continue" && round.failed ? { capture: round.failed.n } : {}),
  };
  const entry = {
    ...record,
    ...(action === "continue" ? { done: problem === null } : {}),
    reply: typeof reply.result === "string" ? reply.result : "",
    ...recordedUsageOf(call.provider, reply),
    at: new Date().toISOString(),
  };
  const recorded = action !== "reread" || problem === null || problem.reason === "check-failed";
  if (round.action === "continue" && round.failed?.outcome === "exceeded") {
    stored.design_fixes = designFixes(stored) + 1;
  }
  writeLaunch(launchPath, { ...stored, ...(action === "reread" && recorded ? { ...await comparisonOf(prepared, tree), pending_reread: undefined } : {}), ...checks, ...latestThreadUsage(launchPath), ...(recorded ? { [key]: [...earlier, entry] } : {}) });
  const shown = { ...record, ...shownOf(call.provider, reply) };
  return problem ? stopped(action, problem, shown) : { action, ok: true, ...shown };
};

export const repair = async (call: WorktreeCall): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "repair");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const { gate, stored, launch } = prepared;
  if (listOf(stored, "reviews").length === 0) return stop({ reason: "not-reviewed", next: resumeWith(worktree), detail: `launch.json of ${worktree} has no review record.` });
  const last = currentReviewOf(stored);
  if (last === null) return stop({ reason: "not-reviewed", next: resumeWith(worktree), detail: `The last review record of ${worktree} has no required array.` });
  const { required } = last;
  if (required.length === 0) {
    return stop({ reason: "nothing-to-repair", next: resumeWith(worktree), detail: `The last review of ${worktree} left no required finding.` });
  }
  const before = treeHash(gate.root);
  if (before !== last.tree) {
    return stop({ reason: "review-stale", next: verifyChange(worktree), detail: `The last review saw the working tree ${String(last.tree)}, and it is ${before} now.` });
  }
  if (last.issue_digest !== launch.issue_digest) {
    return stop({ reason: "review-stale", next: verifyChange(worktree), detail: `The last review judged a version of Issue #${launch.issue} other than the agreed one.` });
  }
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText);

  const prompt = repairPrompt(launch.issue, launch.base, required.map(repairLine).join("\n"));
  return resumeRound(prepared, prompt, before, issueText.title, { action: "repair", reviewRound: last.round });
};

const readDigestOf = (stored: Record<string, unknown>): unknown => {
  if (pendingVerification(stored)) return undefined;
  const read = lastOf(stored, "rereads") ?? objectOf(stored.implement);
  return read?.agreement_generation === stored.agreement_generation ? read?.issue_digest : undefined;
};

export const reread = async (call: WorktreeCall): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "reread");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const { gate, stored, launch } = prepared;
  if (readDigestOf(stored) === launch.issue_digest) {
    return stop({ reason: "nothing-to-reread", next: resumeWith(worktree), detail: `The implementing session of ${worktree} has already read the agreed version of Issue #${launch.issue}.` });
  }
  const issueText = agreedTextOf(launch, worktree, "start");
  if ("reason" in issueText) return stop(issueText);

  const before = treeHash(gate.root);
  const verification = await verifyBeforeWork(prepared, prepared.child, issueText.body);
  if (verification) return stop(verification);
  const prompt = rereadPrompt(launch.issue, launch.repository, issueText, launch.base) + reservedTests(stored);
  return resumeRound(prepared, prompt, before, issueText.title, { action: "reread" });
};

const capturePromptOf = (launch: Launch, { exit_code, log_tail }: Record<string, unknown>) => captureFailedPrompt({
  ...launch,
  how: typeof exit_code === "number" ? `with exit code ${exit_code}` : "without an exit code",
  logTail: typeof log_tail === "string" ? log_tail : "",
});

export const continueWork = async (call: WorktreeCall, source: "direct" | "run" = "direct"): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "continue");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared);
  const { gate, stored, launch } = prepared;
  const state = restack(worktree, stored, launch);
  if ("reason" in state) return stop(state);
  if (!state.done && state.unreadable) return stop({ reason: "worktree-unreadable", detail: state.detail });
  const failedCheck = failedCheckOf(stored);
  const tree = state.done && failedCheck === null ? treeHash(gate.root) : null;
  const plan = tree === null ? null : captureStateOf(prepared, tree);
  const unrepaired = plan?.decision === "execute" ? plan.failed : null;
  if (unrepaired?.outcome === "exceeded") {
    if (designFixes(stored) >= 3) return stop({ reason: "design-limit", detail: JSON.stringify(unrepaired.differences) });
    const agreed = agreedTextOf(launch, worktree);
    if ("reason" in agreed) return stop(agreed);
    const prompt = designRepairPrompt(launch.issue, unrepaired.differences);
    return resumeRound(prepared, prompt, tree, agreed.title, { action: "continue", failed: unrepaired });
  }
  let prompt = failedCheck ?? (state.done
    ? unrepaired && capturePromptOf(launch, unrepaired)
    : continuePrompt(launch.issue, launch.repository, launch.base, state.detail));
  if (prompt === null) {
    return stop({ reason: "nothing-to-continue", next: resumeWith(worktree), detail: `The change in ${worktree} is already committed onto ${commitOntoOf(stored, launch)}, so no work is left to finish.` });
  }
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText);

  const before = treeHash(gate.root);
  if (typeof prompt !== "string") {
    const command = checkCommandOf(worktree);
    if (source === "run" && command === null) return stop(checkFailure(worktree, prompt));
    prompt = checkFailedPrompt({
      ...launch,
      command: command?.join(" ") ?? "check:feedback",
      exitCode: prompt.exit_code,
      logTail: prompt.log_tail,
    });
  }
  return resumeRound(prepared, prompt, before, issueText.title, { action: "continue", failed: unrepaired ?? undefined });
};

const resumedFields = ["round", "changed", "cost_usd", "usage", "duration_ms"];
const stepsByAction = {
  implement: { run: implement, fields: ["cost_usd", "usage", "duration_ms", "resumed"], advanceOn: ["check-failed"] },
  reread: { run: reread, fields: resumedFields, advanceOn: ["check-failed"] },
  repair: { run: repair, fields: resumedFields, advanceOn: ["check-failed"] },
  review: { run: review, fields: ["round", "verdict", "required_keys", "cost_usd", "usage"], advanceOn: [] },
  continue: { run: (call: WorktreeCall) => continueWork(call, "run"), fields: resumedFields, advanceOn: ["nothing-to-continue"] },
  capture: { run: capture, fields: ["decision", "n"], advanceOn: ["capture-failed", "design-exceeded", "not-done"] },
};

type StepAction = keyof typeof stepsByAction;
type Next = { kind: "call"; action: StepAction } | { kind: "done" } | ({ kind: "stop" } & Problem);

export const currentReviewOf = (stored: Record<string, unknown>): (Record<string, unknown> & { required: unknown[] }) | null => {
  const last = lastOf(stored, "reviews");
  return last !== null && Array.isArray(last.required) ? (last as Record<string, unknown> & { required: unknown[] }) : null;
};

const requiredKeysOf = (record: unknown): unknown[] => {
  return listOf(objectOf(record) ?? {}, "required").map(entry => objectOf(entry)?.key);
};

const reopenedAgain = (entry: unknown): boolean => {
  return listOf(objectOf(entry) ?? {}, "reopened").length > 0;
};

type Counterexample = { line: string; key: string; base: "fails" | "unrunnable" };

const counterexamplesOf = (record: Record<string, unknown> | null) => {
  const found = new Map<string, Counterexample>();
  for (const value of listOf(record ?? {}, "required")) {
    const entry = objectOf(value);
    if (entry === null || reopenedAgain(entry) || entry.basis !== "quoted") continue;
    if (typeof entry.quote !== "string" || entry.quote.trim() === "") continue;
    if (objectOf(entry.proof)?.kind !== "test") continue;
    const base = objectOf(entry.base)?.verdict;
    if (base !== "fails" && base !== "unrunnable") continue;
    if (base === "unrunnable" && objectOf(entry.current)?.verdict !== "fails") continue;
    const line = citedTextOf(entry.quote);
    found.getOrInsert(base + ":" + line, { line, key: String(entry.key), base });
  }
  return found;
};

const settlingStop = (worktree: string, reviews: unknown[]): Next | null => {
  const records = reviews.map(objectOf);
  const digest = records.at(-1)?.issue_digest;
  if (typeof digest !== "string" || digest === "") return null;
  const rounds = records
    .filter((record) => record?.issue_digest === digest)
    .map(record => ({ round: String(record?.round), found: counterexamplesOf(record) }));
  for (const [key, { line, base }] of rounds.at(-1)!.found) {
    const hits = rounds.flatMap(({ round, found }) => {
      const hit = found.get(key);
      return hit === undefined ? [] : [`round ${round} (${hit.key})`];
    });
    if (hits.length >= 3) {
      const outcome = base === "fails" ? "fails" : "fails on the current tree but cannot run";
      const detail = `${hits.length} review rounds reported a new required finding that quotes the specification line ${JSON.stringify(line)} with a test proof that ${outcome} on the base commit: ${hits.join(", ")}.`;
      const instruction = "仕様行・巡・key と required を示す。要求や範囲を変えるなら /scoping → start から合意を確認して再開。";
      const next = base === "fails" ? guide("ask", instruction) : recoverWith(worktree, "repair", instruction + "比較元では実行不能。同じ要求での続行を人が選んだ場合だけ一度修正する。");
      return { kind: "stop", reason: "not-settling", detail, next };
    }
  }
  return null;
};

const clarify = guide("ask", "required を示し、要求・範囲・権限を /scoping で本文に反映して start から合意を確認して再開。引用のない証明付き指摘が残れば引き取りか再実装を人が決める。");

export const convergenceStop = (worktree: string, stored: Record<string, unknown>, current: { required: unknown[] }): Next | null => {
  const reviews = listOf(stored, "reviews");
  const before = objectOf(reviews.at(-2));
  const unchanged = before !== null && repairAnswering(stored, before.round)?.changed === false;
  if (unchanged && current.required.some(reopenedAgain)) {
    const kept = current.required.filter(reopenedAgain).map((entry) => String(objectOf(entry)?.key));
    const detail = `The repair after review round ${String(before.round)} changed nothing, and the next review kept ${kept.join(", ")} open.`;
    return { kind: "stop", reason: "disagreement", next: clarify, detail };
  }
  if (reviews.length < 3) return null;
  const [first, second, third] = reviews.slice(-3).map(requiredKeysOf);
  const shared = new Set(first).intersection(new Set(second));
  const stuck = third.filter(key => typeof key === "string" && shared.has(key));
  if (stuck.length > 0) {
    const detail = `${stuck.join(", ")} stayed required in each of the last 3 review rounds.`;
    return { kind: "stop", reason: "not-converging", next: clarify, detail };
  }
  return settlingStop(worktree, reviews);
};

const reviewOrContinue = (worktree: string, prepared: Prepared, tree: string | null, capture?: ReturnType<typeof captureStateOf>): Next => {
  const { stored, launch } = prepared;
  const state = worktreeStateOf(worktree, stored, launch);
  const last = lastOf(stored, "continues");
  if (!state.done) {
    if (state.unreadable) return { kind: "stop", reason: "not-done", detail: state.detail };
    if (last?.done === false && last.tree === tree) {
      const detail = `continue round ${String(last.round)} ended with the change still not committed onto its target commit, and the working tree has not changed since.`;
      return { kind: "stop", reason: "not-done", detail, next: recoverWith(worktree, "continue", "変更が進まない。再試行を人が選んだ場合だけ続行する。") };
    }
    return { kind: "call", action: "continue" };
  }
  const plan = capture ?? (tree === null ? null : captureStateOf(prepared, tree));
  if (plan?.decision !== "execute") return { kind: "call", action: "review" };
  const { failed } = plan;
  if (failed === null) return { kind: "call", action: "capture" };
  if (failed.outcome === "exceeded" && designFixes(stored) >= 3) {
    return { kind: "stop", reason: "design-limit", detail: JSON.stringify(failed.differences),
      next: guide("ask", designGuide) };
  }
  if (last?.capture === failed.n) {
    const detail = `Capture ${String(failed.n)} failed on the working tree ${String(failed.tree)}, and the implementing session changed nothing after it. See last_capture.log_tail in the summary.`;
    return { kind: "stop", reason: "capture-failed", next: recoverWith(worktree, "capture", "修正が進まない。last_capture.log_tail を人に示し、原因解消後に撮り直す。"), detail };
  }
  return { kind: "call", action: "continue" };
};

export const reviewOrderProblem = ({ reviews }: Record<string, unknown>): Problem | null => {
  if (reviews === undefined) return null;
  if (Array.isArray(reviews) && reviews.every((record, index) => objectOf(record)?.round === index + 1)) return null;
  return { reason: "review-inconsistent", detail: "Review rounds must be numbered consecutively from 1. Inspect launch.json before resuming." };
};

const recordProblem = (stored: Record<string, unknown>): Problem | null => {
  const problem = reviewOrderProblem(stored);
  if (problem) return problem;
  const current = currentReviewOf(stored);
  if (current && Object.hasOwn(current, "verdict") && current.verdict !== verdictOf(current.required.length > 0)) {
    const detail = current.verdict === "accepted" || current.verdict === "rejected"
      ? `The last review says ${current.verdict} but records ${current.required.length} required findings. Inspect launch.json before resuming.`
      : "The last review verdict must be accepted or rejected. Inspect launch.json before resuming.";
    return { reason: "review-inconsistent", detail };
  }
  return checkRecordProblem(stored);
};

export const nextOf = (worktree: string, prepared: Prepared | null, running = false, inspect = !running): Next => {
  if (prepared === null) return { kind: "stop", ...notPrepared(worktree) };
  const { gate, stored, launch } = prepared;
  const problem = recordProblem(stored);
  if (problem) return { kind: "stop", ...problem };
  if (implementStateOf(stored) !== "finished") return { kind: "call", action: "implement" };
  if (readDigestOf(stored) !== launch.issue_digest) return { kind: "call", action: "reread" };
  const failed = failedCheckOf(stored);
  if (failed !== null) {
    if (running && (failed.action === "continue" || checkCommandOf(worktree) === null)) {
      return { kind: "stop", ...checkFailure(worktree, failed) };
    }
    return { kind: "call", action: "continue" };
  }
  const current = currentReviewOf(stored);
  const tree = treeHash(gate.root);
  if (!current || tree === null || tree !== current.tree || current.issue_digest !== launch.issue_digest || current.agreement_generation !== stored.agreement_generation || repairAnswering(stored, current.round) !== null) {
    return reviewOrContinue(worktree, prepared, tree);
  }
  if (current.required.length > 0) return convergenceStop(worktree, stored, current) ?? { kind: "call", action: "repair" };

  const capture = captureStateOf(prepared, tree);
  if (!running && capture.decision === "execute" && capture.invalid) return { kind: "stop", reason: "invalid-capture", next: resumeWith(worktree, "媒体を確認し、原因解消後に撮り直して再レビューする。"), detail: capture.invalid };
  if (capture.decision === "execute" || (capture.decision === "reused" && capture.passed.n !== current.capture)) return reviewOrContinue(worktree, prepared, tree, capture);
  const changed = issueChange(launch, worktree, inspect ? "inspect" : undefined);
  if (changed) return { kind: "stop", ...changed };
  if (launch.check_required && !checkEvidenceOf(stored).review_check) {
    return { kind: "stop", reason: "check-unverified", detail: "No passing local check for the reviewed tree." };
  }
  return { kind: "done" };
};

const reviewSpentOf = (provider: Provider, reviews: Record<string, unknown>) => {
  const sides = SIDES.map((side) => objectOf(reviews[side]));
  return countsTokens(provider)
    ? { usage: sides.reduce<Usage>((sum, side) => addUsage(sum, side?.usage), NO_USAGE) }
    : { cost_usd: sides.reduce((sum, side) => sum + countOf(side?.cost_usd), 0) };
};

const stepOf = (provider: Provider, action: StepAction, result: Result): Record<string, unknown> => {
  const reviews = objectOf(result.reviews);
  const fields: Record<string, unknown> =
    action === "review"
      ? {
          ...result,
          required_keys: Array.isArray(result.required) ? requiredKeysOf(result) : undefined,
          ...(reviews === null ? {} : reviewSpentOf(provider, reviews)),
        }
      : result;
  const names = ["action", "ok", ...stepsByAction[action].fields, "reason"];
  return Object.fromEntries(names.filter((name) => fields[name] !== undefined).map((name) => [name, fields[name]]));
};

const launchFileOf = (worktree: string): string | null => {
  const gate = gateAt(worktree);
  return gate === null ? null : join(gate.dir, LAUNCH_FILE);
};

const lastReplyOf = (stored: Record<string, unknown>): string | null => {
  const records = [stored.implement, ...listOf(stored, "repairs"), ...listOf(stored, "rereads"), ...listOf(stored, "continues")];
  const replies = records.flatMap((record) => {
    const { reply, at } = objectOf(record) ?? {};
    return typeof reply === "string" && reply !== "" ? [{ reply, at: String(at ?? "") }] : [];
  });
  return replies.reduce<{ reply: string; at: string } | null>((latest, entry) => (latest === null || entry.at >= latest.at ? entry : latest), null)?.reply ?? null;
};

const unresolvedOf = (stored: Record<string, unknown>) => {
  const reviews = listOf(stored, "reviews");
  const gaps: { round: number; field: string; key?: string }[] = [];
  const findings = new Map<string, { key: string; kind: string; location: unknown; problem: unknown; observations: unknown[] }>();
  const outside = new Map<string, Record<string, unknown>>();
  let required: Iterable<string> = [];

  for (const [index, value] of reviews.entries()) {
    const record = objectOf(value) ?? {};
    const round = index + 1;
    const gap = (field: string, key?: string) => gaps.push({ round, field, key });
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
    const next = byKey("required", listOf(record, "required"));
    const rechecks = byKey("rechecks", listOf(record, "rechecks"));
    const previous = SIDES.map((side) => {
      const field = `${side}.previous`;
      return { field, votes: byKey(field, listOf(objectOf(record[side]) ?? {}, "previous")) };
    });
    for (const key of required) {
      const item = findings.get(key);
      if (!item) continue;
      const check = rechecks.get(key);
      item.observations.push({
        round, tree: record.tree, recheck: check ?? null,
        self: previous[0].votes.get(key) ?? null, independent: previous[1].votes.get(key) ?? null,
      });
      if (Array.isArray(check?.out_of_scope)) {
        if (check.out_of_scope.length) outside.set(key, { ...item, kind: "out-of-scope", round, matches: check.out_of_scope });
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
        const treatment = treated?.treatment;
        const known = finding && nonEmpty(treatment);
        if (!known) gap(`${side}.${finding ? "treatments" : "findings"}`, key);
        const kind = next.has(key) ? "required" : known ? treatment : "unconfirmed";
        const item = {
          key, kind, location: finding?.location, problem: finding?.problem,
          condition: finding?.condition, proof: finding?.proof,
          observations: [{ round, tree: record.tree, treatment: treated }],
        };
        findings.set(key, item);
        const matches = treated?.out_of_scope ?? next.get(key)?.out_of_scope;
        if (Array.isArray(matches) && matches.length) outside.set(key, { ...item, kind: "out-of-scope", round, matches });
      }
    }
    for (const [key, entry] of next) {
      if (findings.has(key)) continue;
      gap("findings", key);
      findings.set(key, { key, kind: "required", location: entry?.location, problem: entry?.problem, observations: [] });
    }
    required = next.keys();
  }
  return { unresolved: reviews.length ? [...findings.values(), ...outside.values()] : null, review_gaps: gaps };
};

const checkEvidenceOf = (stored: Record<string, unknown>) => {
  const tree = currentReviewOf(stored)?.tree;
  const check = lastOf(stored, "checks");
  return { last_check: check, last_capture: lastOf(stored, "captures"), review_check: passedCheckFor(check, tree) ? "passed" : null };
};

const interruptedOf = (dir: string) => {
  if (existsSync(join(dir, "result.json"))) return null;
  try {
    const line = readFileSync(join(dir, "progress.jsonl"), "utf8").split("\n").at(-2);
    const progress = line && parseObject(line);
    if (!progress) return null;
    const { total_cost_usd, total_usage } = progress;
    if (typeof total_cost_usd === "number") return { total_cost_usd };
    const usage = objectOf(total_usage);
    return usage && Object.keys(NO_USAGE).every(key => typeof usage[key] === "number") ? { total_usage: usage } : null;
  } catch {
    return null;
  }
};

const runsOf = (root: string, runId?: string) => {
  const ids = readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^run-\d+-\d+-[a-zA-Z0-9]+$/.test(entry.name))
    .map(entry => entry.name).sort();
  const runs = [];
  for (const id of ids) {
    const result = objectOf(readJson(join(root, id, "result.json")));
    if (result?.action !== "run" || !isProvider(result.provider) || !listOf(result, "steps").length) continue;
    const { provider, usage, cost_usd } = result;
    runs.push(countsTokens(provider) ? { provider, usage } : { provider, cost_usd });
  }
  const latest = ids.at(-1);
  return {
    latest_run: latest ? join(root, latest) : null,
    recorded_runs: runs.length ? runs : null,
    interrupted: runId && ids.includes(runId) ? interruptedOf(join(root, runId)) : null,
  };
};

export const inspect = ({ worktree, runId }: WorktreeCall): Result => {
  const prepared = preparedAt(worktree);
  if (!prepared) return stopped("inspect", notPrepared(worktree));
  const { stored, launch, launchPath } = prepared;
  const reply = lastReplyOf(stored);
  const reviews = listOf(stored, "reviews");
  const last = objectOf(reviews.at(-1));
  return {
    action: "inspect", ok: true, launch_file: launchPath,
    repository: launch.repository, issue: launch.issue, branch: launch.branch, base: launch.base,
    worktree: prepared.gate.root, head: git(["rev-parse", "HEAD"], prepared.gate.root),
    last_publication: lastOf(stored, "publications"),
    verified: { self: objectOf(last?.self)?.verified ?? null, independent: objectOf(last?.independent)?.verified ?? null },
    reviews: stored.reviews ?? null, ...unresolvedOf(stored),
    test_comparison: stored.test_comparison,
    implement_reply: objectOf(stored.implement)?.reply ?? null,
    latest_reply: reply,
    ...runsOf(prepared.gate.dir, runId),
    ...usageOf(prepared.gate.dir),
    ...checkEvidenceOf(stored),
    check_required: launch.check_required ?? false,
    no_publish: launch.no_publish ?? false,
    capture_script: captureScript(prepared.gate.dir, prepared.launch),
    report: reportFieldOf(reply),
    verdicts: reviews.map(review => objectOf(review)?.verdict ?? null),
  };
};

const reportFieldOf = (reply: string | null): Record<string, string> | null => {
  if (reply === null) return null;
  const report = reportOf(reply);
  return report === null ? { reply } : { cannot_reach: report.cannot_reach, better_approach: report.better_approach };
};

const runProgress = (provider: Provider) => ({
  steps: [] as Record<string, unknown>[],
  provider,
  ...(countsTokens(provider) ? { usage: NO_USAGE } : {}),
  cost_usd: 0,
});

export const runFields = (
  call: WorktreeCall, stored = preparedAt(call.worktree)?.stored ?? {},
  progress = runProgress(recordedProviderOf(stored) ?? chosenProviderOf(call.provider)),
): Record<string, unknown> => {
  const current = currentReviewOf(stored);
  return {
    verdict: current?.verdict ?? null,
    required: current?.required ?? [],
    report: reportFieldOf(lastReplyOf(stored)),
    rounds: listOf(stored, "reviews").length,
    ...progress,
    launch_file: launchFileOf(call.worktree),
  };
};

const MAX_STEPS = 20;

export const boundedNext = (next: Next, steps: readonly Record<string, unknown>[], worktree: string): Next => {
  if (next.kind !== "call") return next;
  if (steps.length >= MAX_STEPS) {
    const detail = `Stopped after ${MAX_STEPS} steps before ${next.action}.`;
    return { kind: "stop", reason: "step-limit", detail, next: guide("ask", "進捗と残作業を人に示し、続行の承認後だけ再開する。", ["resume", worktree]) };
  }
  const previous = steps.at(-1)?.action;
  if (next.action === previous) {
    const detail = `${previous} succeeded without advancing launch.json, and the next step would call ${previous} again.`;
    return { kind: "stop", reason: "no-progress", next: guide("report", "launch_file を示し、同じ操作を繰り返さない。"), detail };
  }
  return next;
};

export const runRounds = async (call: WorktreeCall, progressPath?: string): Promise<Result> => {
  const { worktree, model, effort } = call;
  let prepared = preparedAt(worktree);
  if (prepared && Object.keys(call.restrictions ?? {}).length && !recordProblem(prepared.stored)) {
    writeLaunch(prepared.launchPath, { ...prepared.stored, ...call.restrictions });
    prepared = preparedAt(worktree);
  }
  const stored = prepared?.stored ?? {};
  const provider = providerOf(call, stored);
  if (typeof provider !== "string") return stopped("run", provider, runFields(call, stored));
  const childCall: ChildCall = { worktree, model, effort, provider };
  const progress = runProgress(provider);
  const finish = (problem?: Problem): Result => {
    const fields = runFields(call, prepared?.stored ?? {}, progress);
    if (problem) return stopped("run", problem, fields);
    return { action: "run", ok: true, ...fields };
  };

  for (;;) {
    const next = boundedNext(nextOf(worktree, prepared, true), progress.steps, worktree);
    if (next.kind === "done") return finish();
    if (next.kind === "stop") return finish(next);
    const { run, advanceOn } = stepsByAction[next.action];
    const result = await run(childCall);
    prepared = preparedAt(worktree);
    const failure = () => finish({ reason: String(result.reason), detail: String(result.detail), diagnostic: result.diagnostic, next: result.next });
    if (next.action === "continue" && result.reason === "check-failed" && result.round === undefined) return failure();

    const step = stepOf(provider, next.action, result);
    progress.steps.push(step);
    progress.cost_usd += countOf(step.cost_usd);
    if (progress.usage) progress.usage = addUsage(progress.usage, step.usage);
    const total = progress.usage ? { total_usage: progress.usage } : { total_cost_usd: progress.cost_usd };
    const warning = prepared && warningOf(usageOf(prepared.gate.dir).review_output_tokens);
    const line = `${JSON.stringify({ ...step, ...total, ...(warning && { warning }) })}\n`;
    process.stderr.write(line);
    if (progressPath) {
      try {
        appendFileSync(progressPath, line);
      } catch (error) {
        return finish({ reason: "log-failed", detail: String(error) });
      }
    }
    if (!result.ok && !advanceOn.some(reason => reason === result.reason)) return failure();
  }
};
