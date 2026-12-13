/// <reference types="node" />
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { git, LAUNCH_FILE, readJson, treeHash } from "../../_lib/gate_record.ts";
import { agyConversationLost, agyReplyOf, runAgyOnce } from "./agy-child.ts";
import { type ChildOutcome, type ChildRun, GIVE_REPLY, runClaudeOnce } from "./claude-child.ts";
import { addUsage, codexReplyOf, countOf, maxUsage, NO_ROLLOUT, NO_USAGE, runCodexOnce, type Usage, usageSince } from "./codex-child.ts";
import { agreedIssueOf, ASSESSED, type ChildCall, chosenProviderOf, commitAll, commitOntoOf, digestOf, implementedAt, gateAt, headShapeOf, holding, implementStateOf, isStackedOn, type Launch, listOf, nonEmpty, notDoneOf, notPrepared, objectOf, oneLine, openIssueOf, outputOf, parseObject, type Prepared, preparedAt, type Problem, type Provider, providerOf, recordedProviderOf, type Result, runQuiet, type Side, SIDES, stopped, uncommittedOf, type WorktreeCall, worktreeStateOf, writeLaunch } from "./launch-state.ts";
import { capturedParagraph, captureFailedPrompt, NO_PLAYWRIGHT_NOTE, continuePrompt, earlierParagraph, recheckedParagraph, INDEPENDENT_JUDGING_SCHEMA, INDEPENDENT_REVIEW_SCHEMA, independentOpening, type IssueText, JUDGE_EARLIER, JUDGING_SCHEMA, notAcceptedPrompt, notCapturedParagraph, checkFailedPrompt, commitMessageOf, promptFor, PUBLISHED_FIELDS, repairPrompt, replyParagraph, reportOf, rereadPrompt, resumePrompt, REVIEW_SCHEMA, REVIEW_TOOLS, reviewPrompt, ROLES, selfOpening, STATES } from "./prompts.ts";
import { checkCommandOf, checkFailure, checkTurn, failedCheckOf, lastCheckOf } from "./check.ts";
import { capture, captureLocationOf, captureStateOf, filesOf, hasPlaywrightConfig, MEDIA_DIR } from "./capture.ts";
import { type Found, scopeOf } from "./scope.ts";
import { basisOf, citedTextOf, type Finding, findingsOf, treat, type Treated } from "./treatments.ts";
import { type Recheck, recheckAll, rerunByProof, suppressionOf } from "./rechecks.ts";

const CHILD_TIMEOUT_MS = 3_600_000;

const agreedTextOf = (launch: Launch, worktree: string): IssueText | Problem => {
  const agreed = agreedIssueOf(launch, worktree);
  if (!("found" in agreed)) return agreed;
  const { title, body } = agreed.found;
  return { title, body: typeof body === "string" ? body : "" };
};

interface CommitTarget {
  onto: string;
  message: string;
}

const commitTargetOf = (stored: Record<string, unknown>, launch: Launch, { title }: IssueText): CommitTarget => ({
  onto: commitOntoOf(stored, launch),
  message: commitMessageOf(launch.issue, title),
});

const restack = (worktree: string, stored: Record<string, unknown>, launch: Launch): Problem | null => {
  if (uncommittedOf(worktree) !== "") return null;
  const shape = headShapeOf(worktree);
  const onto = commitOntoOf(stored, launch);
  if (typeof shape === "string" || isStackedOn(shape, onto)) return null;
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return issueText;
  const reset = runQuiet("git", ["reset", "--soft", onto], worktree);
  if (reset.status !== 0) return { reason: "commit-failed", detail: outputOf(reset) };
  if (runQuiet("git", ["diff", "--cached", "--quiet"], worktree).status === 0) return null;
  const committed = runQuiet("git", ["commit", "-m", commitMessageOf(launch.issue, issueText.title)], worktree);
  return committed.status === 0 ? null : { reason: "commit-failed", detail: outputOf(committed) };
};

const commitUncommitted = (worktree: string, { onto, message }: CommitTarget): Problem | null => {
  const uncommitted = uncommittedOf(worktree);
  return typeof uncommitted !== "string" || uncommitted === "" ? null : commitAll(worktree, onto, () => message);
};

interface Settled {
  checks: Record<string, unknown>;
  problem: Problem | null;
}

const settleTurn = async (
  worktree: string, root: string, stored: Record<string, unknown>, launch: Launch, commit: CommitTarget, action: "implement" | ResumedRound["action"],
): Promise<Settled> => {
  const check = await checkTurn(worktree, root, stored);
  if (check?.outcome === "failed") check.action = action;
  const checks = check === null ? {} : { checks: [...listOf(stored, "checks"), check] };
  const latest = check ?? failedCheckOf(stored);
  if (latest?.outcome === "failed") return { checks, problem: checkFailure(worktree, latest) };
  return { checks, problem: commitUncommitted(worktree, commit) ?? restack(worktree, stored, launch) ?? notDoneOf(worktree, stored, launch) };
};

const issueChange = (launch: Launch, worktree: string): Problem | null => {
  const agreed = agreedTextOf(launch, worktree);
  return "reason" in agreed ? agreed : null;
};

const alreadyImplemented = (worktree: string): string =>
  `The implementing session of ${worktree} has finished. Call implement with --fresh to discard its records and start a new session.`;

type Outcome = ChildOutcome & ({ provider: "claude" } | { provider: Exclude<Provider, "claude">; reply: Record<string, unknown> | string });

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

const replyOf = (outcome: Outcome): Record<string, unknown> | string => {
  const failure = failureOf(outcome);
  if (failure !== null) return failure;
  if (outcome.provider !== "claude") return outcome.reply;
  return parseObject(outcome.stdout) ?? `claude -p printed no JSON object. ${tailOf(outcome)}`;
};

const turnResultsOf = (stdout: string): Record<string, unknown>[] =>
  stdout
    .split("\n")
    .map(parseObject)
    .filter((line): line is Record<string, unknown> => line?.type === "result");

const everyTurnReplyOf = (outcome: Outcome): Record<string, unknown> | string => {
  const failure = failureOf(outcome);
  if (failure !== null) return failure;
  if (outcome.provider !== "claude") return outcome.reply;
  const turns = turnResultsOf(outcome.stdout);
  if (turns.length === 0) return `claude -p printed no result event. ${tailOf(outcome)}`;
  const said = turns.map((turn) => turn.result).filter(nonEmpty);
  return { ...turns[turns.length - 1], result: said.map((text) => text.trim()).join("\n\n") };
};

const sessionReplyOf = (outcome: Outcome): (Record<string, unknown> & { session_id: string }) | string => {
  const reply = everyTurnReplyOf(outcome);
  if (typeof reply === "string") return reply;
  if (typeof reply.session_id !== "string") return "the JSON claude -p printed has no session_id string.";
  return reply as Record<string, unknown> & { session_id: string };
};

const spentOf = (provider: Provider, reply: Record<string, unknown>) =>
  countsTokens(provider) ? { usage: reply.usage } : { cost_usd: reply.total_cost_usd };

const recordedUsageOf = (provider: Provider, reply: Record<string, unknown>) =>
  countsTokens(provider) ? { usage: reply.usage, thread_usage: reply.thread_usage } : {};

const sinceBaseline = <T extends Record<string, unknown>>(provider: Provider, reply: T, baseline: Usage): T =>
  countsTokens(provider) ? { ...reply, usage: usageSince(reply.usage, baseline), thread_usage: addUsage(NO_USAGE, reply.usage) } : reply;

const RECORD_LISTS = ["repairs", "rereads", "continues"];

const threadRecordsOf = (stored: Record<string, unknown>): (Record<string, unknown> | null)[] => [
  objectOf(stored.implement),
  ...RECORD_LISTS.flatMap((name) => listOf(stored, name).map(objectOf)),
  ...listOf(stored, "reviews").flatMap((review) => SIDES.map((side) => objectOf(objectOf(review)?.[side]))),
];

const baselineOf = (stored: Record<string, unknown>, thread: unknown): Usage => {
  if (typeof thread !== "string") return NO_USAGE;
  const recorded = objectOf(stored.thread_usage)?.[thread];
  if (recorded !== undefined) return addUsage(NO_USAGE, recorded);
  return threadRecordsOf(stored)
    .filter((record) => record?.session_id === thread)
    .reduce<Usage>((max, record) => maxUsage(max, record?.usage), NO_USAGE);
};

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

type Implemented = Prepared & { implemented: string };

const childAt = (call: WorktreeCall): (Implemented & { child: ChildCall }) | Problem => {
  const prepared = implementedAt(call.worktree);
  if ("reason" in prepared) return prepared;
  const provider = providerOf(call, prepared.stored);
  return typeof provider === "string" ? { ...prepared, child: { ...call, provider } } : provider;
};

const noteThreadUsage = (launchPath: string, reply: Record<string, unknown>): void => {
  const current = objectOf(readJson(launchPath));
  if (current === null) return;
  const threads = objectOf(current.thread_usage) ?? {};
  const thread = String(reply.session_id);
  writeLaunch(launchPath, { ...current, thread_usage: { ...threads, [thread]: maxUsage(addUsage(NO_USAGE, threads[thread]), reply.usage) } });
};

const runChild = async (provider: Provider, run: ChildRun, launchPath: string): Promise<Outcome> => {
  const once = { claude: runClaudeOnce, codex: runCodexOnce, agy: runAgyOnce }[provider];
  const outcome = await once({ ...run, onStart: (pid) => holding?.started(pid) });
  holding?.ended();
  if (!countsTokens(provider)) return { ...outcome, provider };
  const parsed = provider === "agy" ? agyReplyOf(outcome.stdout, run.schema !== undefined) : codexReplyOf(outcome.stdout);
  if (typeof parsed !== "string") noteThreadUsage(launchPath, parsed);
  const reply = typeof parsed === "string" ? `${parsed} ${tailOf(outcome)}` : { ...parsed, duration_ms: outcome.durationMs };
  return { ...outcome, provider, reply };
};

const implementingRun = ({ worktree, model, effort }: WorktreeCall) =>
  ({ model, effort, schema: undefined, cwd: worktree, timeoutMs: CHILD_TIMEOUT_MS, everyTurn: true });

const resumeImplementing = (call: ChildCall, prompt: string, resume: string, launchPath: string): Promise<Outcome> =>
  runChild(call.provider, { ...implementingRun(call), prompt, resume }, launchPath);

const capturableAt = (worktree: string, root: string): boolean => {
  const tree = treeHash(root);
  const files = tree === null ? null : filesOf(worktree, tree);
  return files !== null && hasPlaywrightConfig(files);
};

export const implement = async (given: WorktreeCall): Promise<Result> => {
  const { worktree, fresh } = given;
  const stop = stopped.bind(null, "implement");

  const prepared = preparedAt(worktree);
  if (prepared === null) return stop("not-prepared", notPrepared(worktree));
  const { gate, launchPath, stored, launch } = prepared;
  const provider = fresh ? chosenProviderOf(given.provider) : providerOf(given, stored);
  if (typeof provider !== "string") return stop(provider.reason, provider.detail);
  const call: ChildCall = { ...given, provider };
  const state = implementStateOf(stored);
  if (state === "finished" && !fresh) return stop("already-implemented", alreadyImplemented(worktree));
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText.reason, issueText.detail);

  const startNew = async (): Promise<ImplementChild> => {
    const kept = {
      ...(Object.hasOwn(stored, "publications") ? { publications: stored.publications } : {}),
      ...(Object.hasOwn(stored, "filed") ? { filed: stored.filed } : {}),
    };
    const started = { issue_digest: launch.issue_digest, started_at: new Date().toISOString() };
    const recordOn = (sessionId: string) => ({ ...launch, ...kept, provider, implement: { session_id: sessionId, ...started } });
    const sessionId = provider === "claude" ? randomUUID() : undefined;
    const base = sessionId === undefined ? { ...launch, ...kept, provider, implement: started } : recordOn(sessionId);
    writeLaunch(launchPath, base);
    const onSession = sessionId === undefined ? (id: string) => writeLaunch(launchPath, recordOn(id)) : undefined;
    const prompt = promptFor(launch.issue, launch.repository, issueText, capturableAt(worktree, gate.root));
    const outcome = await runChild(provider, { ...implementingRun(call), prompt, sessionId, onSession }, launchPath);
    return { outcome, resumed: false, issueDigest: launch.issue_digest, base, baseline: NO_USAGE };
  };
  const resume = async (): Promise<ImplementChild> => {
    const earlier = objectOf(stored.implement) ?? {};
    const prompt = resumePrompt(launch.issue, launch.repository, issueText, launch.base);
    const baseline = baselineOf(stored, earlier.session_id);
    const outcome = await resumeImplementing(call, prompt, earlier.session_id as string, launchPath);
    return noSessionOf(outcome, earlier.session_id as string) ? startNew() : { outcome, resumed: true, issueDigest: earlier.issue_digest, base: stored, baseline };
  };
  const child = state === "unfinished" && !fresh ? await resume() : await startNew();
  const replied = sessionReplyOf(child.outcome);
  if (typeof replied === "string") return stop("child-failed", replied);
  const reply = sinceBaseline(provider, replied, child.baseline);

  const { checks, problem: unsettled } = await settleTurn(worktree, gate.root, child.base, launch, commitTargetOf(child.base, launch, issueText), "implement");
  const tree = treeHash(gate.root);
  const finished = {
    session_id: reply.session_id,
    tree,
    issue_digest: child.issueDigest,
    reply: typeof reply.result === "string" ? reply.result : "",
    ...recordedUsageOf(provider, reply),
    at: new Date().toISOString(),
  };
  writeLaunch(launchPath, { ...child.base, ...checks, ...latestThreadUsage(launchPath), implement: finished });
  const shown = { session_id: reply.session_id, tree, ...shownOf(provider, reply), ...(child.resumed ? { resumed: true } : {}) };
  if (unsettled !== null) return stop(unsettled.reason, unsettled.detail, shown);
  return { action: "implement", ok: true, ...shown };
};

type Verdict = "accepted" | "rejected";

interface Review {
  findings: Finding[];
  treatments?: Treated[];
  previous: Record<string, unknown>[];
  verified: unknown;
  session_id: unknown;
  cost_usd?: unknown;
  usage?: unknown;
  thread_usage?: unknown;
  duration_ms: unknown;
  assessments?: unknown;
  documents?: unknown;
  handoff?: unknown;
}

type Published = Pick<Review, "assessments" | "documents" | "handoff">;

type PublishedCheck = (output: Record<string, unknown>) => string | null;

type Unaccepted = { unaccepted: string | null };

const verdictOf = (rejected: boolean): Verdict => (rejected ? "rejected" : "accepted");

const quoted = (values: readonly unknown[]): string => values.map((value) => `\`${String(value)}\``).join(", ");

const repeatedIn = (values: readonly unknown[]): unknown[] => [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];

const PREVIOUS_UNSHAPED = "`previous` must be an array whose every element has a string `key` and a `state` of fixed, open, or withdrawn.";

const previousOf = (value: unknown, keys: readonly string[]): Record<string, unknown>[] | string => {
  if (!Array.isArray(value)) return PREVIOUS_UNSHAPED;
  const judged = value.map(objectOf);
  const named = judged.map((judgment) => judgment?.key);
  const shaped = judged.every((judgment) => typeof judgment?.key === "string" && STATES.includes(judgment.state));
  if (!shaped) return PREVIOUS_UNSHAPED;
  const sameKeys = named.length === keys.length && new Set(named).size === named.length && keys.every((key) => named.includes(key));
  if (sameKeys) return judged as Record<string, unknown>[];
  const missing = keys.filter((key) => !named.includes(key));
  const unknown = [...new Set(named.filter((key) => !keys.includes(key as string)))];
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

const regularFileIn = (root: string, tree: string | null, path: string): boolean => {
  if (tree === null) return false;
  const listed = git(["ls-tree", "-z", tree, "--", path], root);
  const entries = (listed ?? "").split("\0").filter((entry) => entry !== "");
  if (entries.length !== 1) return false;
  const [entry] = entries;
  const mode = entry.slice(0, entry.indexOf(" "));
  return (mode === "100644" || mode === "100755") && entry.slice(entry.indexOf("\t") + 1) === path;
};

const DOCUMENTS_UNSHAPED =
  "`documents` must be an array whose every element is an object with a string `path`, a `role` of current, historical, or proposal, and a non-blank `reason`.";

const documentsUnaccepted = (value: unknown, holds: (path: string) => boolean): string | null => {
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

const publishedUnaccepted = ({ assessments, documents, handoff }: Record<string, unknown>, holds: (path: string) => boolean): string | null =>
  assessmentsUnaccepted(assessments) ?? documentsUnaccepted(documents, holds) ?? handoffUnaccepted(handoff);

export const publishedFieldsOf = (
  { assessments, documents, handoff }: Record<string, unknown>,
  holds: (path: string) => boolean,
): Published | null =>
  publishedUnaccepted({ assessments, documents, handoff }, holds) === null ? { assessments, documents, handoff } : null;

const publishedCheck =
  (root: string, tree: string | null): PublishedCheck =>
  (output) =>
    publishedUnaccepted(output, (path) => regularFileIn(root, tree, path));

const reviewOf = (
  provider: Provider, reply: Record<string, unknown>, keys: readonly string[] | null, published: PublishedCheck | null, body: string,
): Review | Unaccepted => {
  const output = objectOf(reply.structured_output);
  if (!output) return { unaccepted: null };
  const findings = findingsOf(output.findings, body);
  if ("unaccepted" in findings) return findings;
  const previous = keys === null ? [] : previousOf(output.previous, keys);
  if (typeof previous === "string") return { unaccepted: previous };
  const unaccepted = published === null ? null : published(output);
  if (unaccepted !== null) return { unaccepted };
  const publishedFields = published === null ? {} : { assessments: output.assessments, documents: output.documents, handoff: output.handoff };
  return {
    findings,
    previous,
    verified: output.verified,
    session_id: reply.session_id,
    ...spentOf(provider, reply),
    ...(reply.thread_usage === undefined ? {} : { thread_usage: reply.thread_usage }),
    duration_ms: reply.duration_ms,
    ...publishedFields,
  };
};

const FINDINGS_SHAPE =
  "its structured_output is not an object whose findings array has, in every element, a quote that is empty or a line the Issue lets the review cite, and a proof whose kind is none, test, or ast-grep with the path, content, and rule that kind asks for";

const unshapedOf = (keys: readonly string[] | null, published: PublishedCheck | null): string => {
  const shape =
    keys === null ? FINDINGS_SHAPE : `${FINDINGS_SHAPE}, and whose previous array judges each earlier key exactly once as fixed, open, or withdrawn`;
  return published === null ? shape : `${shape} and whose assessments, documents, and handoff are as the prompt asks`;
};

interface ReviewCall {
  keys: readonly string[] | null;
  published: PublishedCheck | null;
  body: string;
  launchPath: string;
  baseline: Usage;
}

const runReview = async (provider: Provider, run: ChildRun, { keys, published, body, launchPath, baseline }: ReviewCall): Promise<Review | string> => {
  const unshaped = unshapedOf(keys, published);
  const firstReply = replyOf(await runChild(provider, run, launchPath));
  if (typeof firstReply === "string") return firstReply;
  const first = sinceBaseline(provider, firstReply, baseline);
  const review = reviewOf(provider, first, keys, published, body);
  if (!("unaccepted" in review)) return review;
  if (!nonEmpty(first.session_id)) return `${unshaped}, and the JSON has no session_id to ask again in.`;
  const prompt = review.unaccepted === null ? GIVE_REPLY : notAcceptedPrompt(review.unaccepted);
  const again = replyOf(await runChild(provider, { ...run, prompt, resume: first.session_id, fork: undefined }, launchPath));
  if (typeof again === "string") return `${unshaped}; asked once more, ${again}`;
  const answered = reviewOf(provider, sinceBaseline(provider, again, baseline), keys, published, body);
  if ("unaccepted" in answered) return `${unshaped}, also after asking once more.${answered.unaccepted === null ? "" : ` ${answered.unaccepted}`}`;
  return answered;
};

const shownReviewOf = ({ thread_usage: _recorded, ...shown }: Review) => shown;

const recordOf = ({ session_id, findings, treatments, previous, verified, assessments, documents, handoff, usage, thread_usage }: Review) => ({
  session_id,
  findings,
  treatments,
  previous,
  verified,
  assessments,
  documents,
  handoff,
  ...(usage === undefined ? {} : { usage }),
  ...(thread_usage === undefined ? {} : { thread_usage }),
});

const earlierLine = ({ key, side, location, condition, problem, action, basis, quote, proof, in_scope, state }: Record<string, unknown>): string =>
  JSON.stringify({ key, side, location, condition, problem, action, basis, quote, proof, in_scope, state });

const repairAnswering = (stored: Record<string, unknown>, reviewRound: unknown): Record<string, unknown> | null => {
  const last = objectOf(listOf(stored, "repairs").at(-1));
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
  round: number, earlier: Record<string, unknown>[], settled: Recheck[], reviews: Record<Side, Review>, treated: Record<Side, Treated[]>,
) => {
  const carried = earlier.flatMap((entry): Record<string, unknown>[] => {
    const rechecked = settled.find((recheck) => recheck.key === entry.key);
    if (rechecked !== undefined) {
      if (rechecked.state !== "open") return [];
      const { in_scope, out_of_scope } = rechecked;
      const scoped = in_scope === undefined ? {} : { in_scope, out_of_scope };
      return [{ ...entry, reopened: [{ side: "launch", reason: rechecked.reason }], ...scoped }];
    }
    const reopened = SIDES.flatMap((judge) =>
      reviews[judge].previous
        .filter((judgment) => judgment.key === entry.key && judgment.state === "open")
        .map((judgment) => ({ side: judge, reason: judgment.reason })),
    );
    return reopened.length > 0 ? [{ ...entry, reopened }] : [];
  });
  const reported = SIDES.flatMap((side) =>
    reviews[side].findings.flatMap(({ location, condition, problem, action, quote, proof }, index) => {
      const { treatment, current, base, in_scope, out_of_scope } = treated[side][index];
      const basis = basisOf(treatment);
      if (basis === null) return [];
      const key = findingKey(round, side, index);
      const scoped = basis === "in-scope" ? { in_scope, out_of_scope } : {};
      return [{ key, side, location, condition, problem, action, reopened: [], basis, quote, proof, current, base, ...scoped }];
    }),
  );
  return [...carried, ...reported];
};

type Head = { commit: string | null; branch: string };

const headOf = (root: string): Head => ({
  commit: git(["rev-parse", "HEAD"], root),
  branch: git(["symbolic-ref", "-q", "HEAD"], root) ?? "",
});

const headLine = ({ commit, branch }: Head): string => `${commit} on ${branch === "" ? "a detached HEAD" : branch}`;

const headMoved = (before: Head, after: Head): Problem | null =>
  before.commit === after.commit && before.branch === after.branch
    ? null
    : { reason: "head-moved", detail: `The worktree's HEAD was ${headLine(before)} before the reviews and ${headLine(after)} after them.` };

const treeChanged = (tree: string | null, after: string | null, what: string): Problem | null =>
  after === tree ? null : { reason: "tree-changed", detail: `The working tree was ${tree} before the reviews and ${after} after ${what}.` };

const treatAll = async (
  root: string, tree: string, base: string, body: string, reviews: Record<Side, Review>, scope: () => Promise<Found>,
): Promise<Record<Side, Treated[]>> => {
  const treated: Record<Side, Treated[]> = { self: [], independent: [] };
  for (const side of SIDES) {
    for (const finding of reviews[side].findings) treated[side].push(await treat(root, tree, base, body, finding, scope));
  }
  return treated;
};

const capturedReviewOf = (worktree: string, stored: Record<string, unknown>, launch: Launch, tree: string): string | Problem => {
  const state = captureStateOf(worktree, launch.base, tree, stored);
  if (state.decision === "reused") return capturedParagraph(MEDIA_DIR, state.passed.files, state.passed.installed !== tree);
  if (state.decision === "not_required") return notCapturedParagraph(MEDIA_DIR, launch.base);
  if (state.decision === "no_playwright") return NO_PLAYWRIGHT_NOTE;
  const detail = `The change in the working tree ${tree} of ${worktree} touches capture-related files and has not been captured. Call capture, then review again.`;
  return { reason: "not-captured", detail };
};

export const review = async (call: WorktreeCall): Promise<Result> => {
  const { worktree, model, effort } = call;
  const stop = stopped.bind(null, "review");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared.reason, prepared.detail);
  const { gate, launchPath, stored, launch, implemented, child: { provider } } = prepared;
  const notDone = notDoneOf(worktree, stored, launch);
  if (notDone !== null) return stop(notDone.reason, notDone.detail);
  const head = headOf(gate.root);
  const tree = treeHash(gate.root);
  if (tree === null) return stop("capture-unavailable", `The working tree of ${worktree} has no tree id.`);
  const captured = capturedReviewOf(worktree, stored, launch, tree);
  if (typeof captured === "object") return stop(captured.reason, captured.detail);
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText.reason, issueText.detail);

  const earlier = listOf(stored, "reviews");
  const round = earlier.length + 1;
  const last = currentReviewOf(stored);
  const required = (last?.required ?? []).map((entry) => objectOf(entry) ?? {});
  if (required.length > 0) {
    const suppressed = suppressionOf(gate.root, last?.tree, tree);
    if (suppressed !== null) return stop(suppressed.reason, suppressed.detail);
  }
  let found: Promise<Found> | null = null;
  const scope = () => (found ??= scopeOf(gate.root, launch.base, tree));
  const rerun = await recheckAll(gate.root, tree, rerunByProof(required, last?.issue_digest !== launch.issue_digest), scope);
  const changedByRechecks = headMoved(head, headOf(gate.root)) ?? treeChanged(tree, treeHash(gate.root), "the proofs ran again");
  if (changedByRechecks !== null) return stop(changedByRechecks.reason, changedByRechecks.detail, { rechecks: rerun });
  const settled = rerun.filter((recheck) => recheck.state !== "unrunnable");
  const judged = required.filter((entry) => !settled.some((recheck) => recheck.key === entry.key));
  const keys = judged.length > 0 ? judged.map((entry) => String(entry.key)) : null;
  const reply = required.length === 0 ? null : repairReplyTo(stored, last?.round);
  const rechecked = settled.map((recheck) => {
    const entry = required.find((candidate) => candidate.key === recheck.key) ?? {};
    return earlierLine({ ...entry, state: recheck.state });
  });
  const judging = [
    ...(keys === null ? [] : [earlierParagraph(judged.map(earlierLine).join("\n"))]),
    ...(rechecked.length === 0 ? [] : [recheckedParagraph(rechecked.join("\n"))]),
  ];
  const closing = keys === null ? [] : [JUDGE_EARLIER];

  const common = { model, effort, cwd: worktree, timeoutMs: CHILD_TIMEOUT_MS, tools: REVIEW_TOOLS };
  const selfSchema = keys === null ? REVIEW_SCHEMA : JUDGING_SCHEMA;
  const independentSchema = keys === null ? INDEPENDENT_REVIEW_SCHEMA : INDEPENDENT_JUDGING_SCHEMA;
  const selfPrompt = reviewPrompt(selfOpening(launch.issue, issueText, launch.base), [captured], [...judging, ...closing], []);
  const independentJudging = [...judging, ...(reply === null ? [] : [replyParagraph(reply)]), ...closing];
  const independentOpened = independentOpening(launch.issue, launch.repository, issueText, launch.base);
  const independentPrompt = reviewPrompt(independentOpened, [captured], independentJudging, [PUBLISHED_FIELDS]);
  const { body } = issueText;
  const [self, independent] = await Promise.all([
    runReview(
      provider,
      { ...common, schema: selfSchema, prompt: selfPrompt, resume: implemented, fork: true },
      { keys, published: null, body, launchPath, baseline: baselineOf(stored, implemented) },
    ),
    runReview(
      provider,
      { ...common, schema: independentSchema, prompt: independentPrompt },
      { keys, published: publishedCheck(gate.root, tree), body, launchPath, baseline: NO_USAGE },
    ),
  ]);
  const results = Object.entries({ self, independent });
  const readable = Object.fromEntries(results.flatMap(([side, result]) => (typeof result === "string" ? [] : [[side, shownReviewOf(result)]])));
  const moved = headMoved(head, headOf(gate.root));
  if (moved !== null) return stop(moved.reason, moved.detail, { reviews: readable });
  if (typeof self === "string" || typeof independent === "string") {
    const failures = results.flatMap(([side, why]) => (typeof why === "string" ? [`The ${side} review gave no readable result: ${why}`] : []));
    return stop("review-failed", failures.join(" "), { reviews: readable });
  }
  const reviews: Record<Side, Review> = { self, independent };
  const changedAfter = treeChanged(tree, treeHash(gate.root), "them") ?? issueChange(launch, worktree);
  if (changedAfter !== null) return stop(changedAfter.reason, changedAfter.detail, { reviews: readable });

  const treated = await treatAll(gate.root, tree, launch.base, body, reviews, scope);
  const treatedReviews: Record<Side, Review> = {
    self: { ...reviews.self, treatments: treated.self },
    independent: { ...reviews.independent, treatments: treated.independent },
  };
  const shown = { self: shownReviewOf(treatedReviews.self), independent: shownReviewOf(treatedReviews.independent) };
  const changedByProofs = headMoved(head, headOf(gate.root)) ?? treeChanged(tree, treeHash(gate.root), "the proofs ran");
  if (changedByProofs !== null) return stop(changedByProofs.reason, changedByProofs.detail, { reviews: shown });

  const nextRequired = requiredAfter(round, required, settled, reviews, treated);
  const verdict = verdictOf(nextRequired.length > 0);
  const record = {
    round,
    tree,
    issue_digest: launch.issue_digest,
    at: new Date().toISOString(),
    verdict,
    required: nextRequired,
    rechecks: rerun,
    self: recordOf(treatedReviews.self),
    independent: recordOf(treatedReviews.independent),
  };
  writeLaunch(launchPath, { ...stored, ...latestThreadUsage(launchPath), reviews: [...earlier, record] });
  return { action: "review", ok: true, round, tree, verdict, required: nextRequired, rechecks: rerun, reviews: shown };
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
  call: ChildCall, prepared: Implemented, prompt: string, before: string | null, commit: CommitTarget, round: ResumedRound,
): Promise<Result> => {
  const { action } = round;
  const { gate, stored, launch, launchPath, implemented } = prepared;
  const baseline = baselineOf(stored, implemented);
  const replied = sessionReplyOf(await resumeImplementing(call, prompt, implemented, launchPath));
  if (typeof replied === "string") return stopped(action, "child-failed", replied);
  const reply = sinceBaseline(call.provider, replied, baseline);

  const { checks, problem } = await settleTurn(call.worktree, gate.root, stored, launch, commit, action);
  const tree = treeHash(gate.root);
  const key = `${action}s`;
  const earlier = listOf(stored, key);
  const record = {
    round: earlier.length + 1,
    ...(round.action === "repair" ? { review_round: round.reviewRound } : {}),
    session_id: reply.session_id,
    tree,
    changed: tree !== before,
    ...(action === "reread" ? { issue_digest: launch.issue_digest } : {}),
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
  writeLaunch(launchPath, { ...stored, ...checks, ...latestThreadUsage(launchPath), ...(recorded ? { [key]: [...earlier, entry] } : {}) });
  const shown = { ...record, ...shownOf(call.provider, reply) };
  return problem ? stopped(action, problem.reason, problem.detail, shown) : { action, ok: true, ...shown };
};

export const repair = async (call: WorktreeCall): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "repair");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared.reason, prepared.detail);
  const { gate, stored, launch, child } = prepared;
  if (listOf(stored, "reviews").length === 0) return stop("not-reviewed", `launch.json of ${worktree} has no review record.`);
  const last = currentReviewOf(stored);
  if (last === null) return stop("not-reviewed", `The last review record of ${worktree} has no required array.`);
  const { required } = last;
  if (required.length === 0) {
    return stop("nothing-to-repair", `The last review of ${worktree} left no required finding.`);
  }
  const before = treeHash(gate.root);
  if (before !== last.tree) {
    return stop("review-stale", `The last review saw the working tree ${String(last.tree)}, and it is ${before} now.`);
  }
  if (last.issue_digest !== launch.issue_digest) {
    return stop("review-stale", `The last review judged a version of Issue #${launch.issue} other than the agreed one.`);
  }
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText.reason, issueText.detail);

  const prompt = repairPrompt(launch.issue, launch.base, required.map(repairLine).join("\n"));
  return resumeRound(child, prepared, prompt, before, commitTargetOf(stored, launch, issueText), { action: "repair", reviewRound: last.round });
};

export const agree = ({ worktree }: WorktreeCall): Result => {
  const stop = (reason: string, detail: string) => stopped("agree", reason, detail);

  const prepared = preparedAt(worktree);
  if (prepared === null) return stop("not-prepared", notPrepared(worktree));
  const { launchPath, stored, launch } = prepared;
  const opened = openIssueOf(launch.issue, launch.repository, worktree);
  if ("reason" in opened) return stop(opened.reason, opened.detail);
  const { found } = opened;
  const digest = digestOf(found);
  const changed = digest !== launch.issue_digest;
  if (changed) writeLaunch(launchPath, { ...stored, issue_digest: digest });
  return { action: "agree", ok: true, issue: launch.issue, issue_digest: digest, changed, title: found.title, body: found.body };
};

const readDigestOf = (stored: Record<string, unknown>): unknown => {
  const rereads = listOf(stored, "rereads");
  return rereads.length > 0 ? objectOf(rereads.at(-1))?.issue_digest : objectOf(stored.implement)?.issue_digest;
};

export const reread = async (call: WorktreeCall): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "reread");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared.reason, prepared.detail);
  const { gate, stored, launch, child } = prepared;
  if (readDigestOf(stored) === launch.issue_digest) {
    return stop("nothing-to-reread", `The implementing session of ${worktree} has already read the agreed version of Issue #${launch.issue}.`);
  }
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText.reason, issueText.detail);

  const before = treeHash(gate.root);
  const prompt = rereadPrompt(launch.issue, launch.repository, issueText, launch.base);
  return resumeRound(child, prepared, prompt, before, commitTargetOf(stored, launch, issueText), { action: "reread" });
};

const capturePromptOf = (worktree: string, { issue, repository, base }: Launch, failed: Record<string, unknown>): string => {
  const files = typeof failed.tree === "string" ? filesOf(worktree, failed.tree) : null;
  const found = files === null ? null : captureLocationOf(files);
  const location = found === null || "specs" in found ? null : found;
  const how = location === null ? "before it started the capture" : typeof failed.exit_code === "number" ? `with exit code ${failed.exit_code}` : "without an exit code";
  return captureFailedPrompt({
    issue,
    repository,
    base,
    how,
    logTail: typeof failed.log_tail === "string" ? failed.log_tail : "",
    location,
  });
};

export const continueWork = async (call: WorktreeCall, source: "direct" | "run" = "direct"): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "continue");

  const prepared = childAt(call);
  if ("reason" in prepared) return stop(prepared.reason, prepared.detail);
  const { gate, stored, launch, child } = prepared;
  const restacked = restack(worktree, stored, launch);
  if (restacked !== null) return stop(restacked.reason, restacked.detail);
  const state = worktreeStateOf(worktree, stored, launch);
  if (!state.done && state.unreadable) return stop("worktree-unreadable", state.detail);
  const failedCheck = failedCheckOf(stored);
  const tree = state.done && failedCheck === null ? treeHash(gate.root) : null;
  const plan = tree === null ? null : captureStateOf(worktree, launch.base, tree, stored);
  const unrepaired = plan?.decision === "execute" ? plan.failed : null;
  const pending = failedCheck ?? (
    !state.done
      ? continuePrompt(launch.issue, launch.repository, launch.base, state.detail)
      : unrepaired !== null
        ? capturePromptOf(worktree, launch, unrepaired)
        : null
  );
  if (pending === null) {
    return stop("nothing-to-continue", `The change in ${worktree} is already committed onto ${commitOntoOf(stored, launch)}, so no work is left to finish.`);
  }
  const issueText = agreedTextOf(launch, worktree);
  if ("reason" in issueText) return stop(issueText.reason, issueText.detail);

  const before = treeHash(gate.root);
  const commit = commitTargetOf(stored, launch, issueText);
  let prompt: string;
  if (typeof pending === "string") {
    prompt = pending;
  } else {
    const command = checkCommandOf(worktree);
    if (source === "run" && command === null) {
      const failure = checkFailure(worktree, pending);
      return stop(failure.reason, failure.detail);
    }
    prompt = checkFailedPrompt({
      issue: launch.issue,
      repository: launch.repository,
      base: launch.base,
      command: command?.join(" ") ?? "check:feedback",
      exitCode: pending.exit_code,
      logTail: pending.log_tail,
    });
  }
  return resumeRound(child, prepared, prompt, before, commit, { action: "continue", failed: unrepaired ?? undefined });
};

const resumedFields = ["round", "changed", "cost_usd", "usage", "duration_ms"];
const stepsByAction = {
  implement: { run: implement, fields: ["cost_usd", "usage", "duration_ms", "resumed"], advanceOn: ["check-failed"] },
  reread: { run: reread, fields: resumedFields, advanceOn: ["check-failed"] },
  repair: { run: repair, fields: resumedFields, advanceOn: ["check-failed"] },
  review: { run: review, fields: ["round", "verdict", "required_keys", "cost_usd", "usage"], advanceOn: [] },
  continue: { run: (call: WorktreeCall) => continueWork(call, "run"), fields: resumedFields, advanceOn: ["nothing-to-continue"] },
  capture: { run: capture, fields: ["decision", "n"], advanceOn: ["capture-failed", "not-done"] },
};

type StepAction = keyof typeof stepsByAction;
type Next = { kind: "call"; action: StepAction } | { kind: "done" } | { kind: "stop"; reason: string; detail: string };

export const currentReviewOf = (stored: Record<string, unknown>): (Record<string, unknown> & { required: unknown[] }) | null => {
  const last = objectOf(listOf(stored, "reviews").at(-1));
  return last !== null && Array.isArray(last.required) ? (last as Record<string, unknown> & { required: unknown[] }) : null;
};

const requiredKeysOf = (record: unknown): unknown[] => {
  const required = objectOf(record)?.required;
  return Array.isArray(required) ? required.map((entry) => objectOf(entry)?.key) : [];
};

const reopenedAgain = (entry: unknown): boolean => {
  const reopened = objectOf(entry)?.reopened;
  return Array.isArray(reopened) && reopened.length > 0;
};

type Counterexample = { line: string; key: string; base: "fails" | "unrunnable" };

const counterexamplesOf = (record: Record<string, unknown> | null): Counterexample[] => {
  const required = record?.required;
  if (!Array.isArray(required)) return [];
  return required.flatMap((value): Counterexample[] => {
    const entry = objectOf(value);
    if (entry === null || reopenedAgain(entry) || entry.basis !== "quoted") return [];
    if (typeof entry.quote !== "string" || entry.quote.trim() === "") return [];
    if (objectOf(entry.proof)?.kind !== "test") return [];
    const base = objectOf(entry.base)?.verdict;
    if (base !== "fails" && base !== "unrunnable") return [];
    if (base === "unrunnable" && objectOf(entry.current)?.verdict !== "fails") return [];
    return [{ line: citedTextOf(entry.quote), key: String(entry.key), base }];
  });
};

const settlingStop = (reviews: unknown[]): Next | null => {
  const records = reviews.map(objectOf);
  const digest = records.at(-1)?.issue_digest;
  if (typeof digest !== "string" || digest === "") return null;
  const rounds = records
    .filter((record) => record?.issue_digest === digest)
    .map((record) => ({ round: String(record?.round), found: counterexamplesOf(record) }));
  for (const { line, base } of rounds[rounds.length - 1].found) {
    const hits = rounds.flatMap(({ round, found }) => {
      const hit = found.find((item) => item.line === line && item.base === base);
      return hit === undefined ? [] : [`round ${round} (${hit.key})`];
    });
    if (hits.length >= 3) {
      const outcome = base === "fails" ? "fails" : "fails on the current tree but cannot run";
      const detail = `${hits.length} review rounds reported a new required finding that quotes the specification line ${JSON.stringify(line)} with a test proof that ${outcome} on the base commit: ${hits.join(", ")}.`;
      return { kind: "stop", reason: "not-settling", detail };
    }
  }
  return null;
};

const convergenceStop = (stored: Record<string, unknown>, current: { required: unknown[] }): Next | null => {
  const reviews = listOf(stored, "reviews");
  const before = objectOf(reviews[reviews.length - 2]);
  const unchanged = before !== null && repairAnswering(stored, before.round)?.changed === false;
  if (unchanged && current.required.some(reopenedAgain)) {
    const kept = current.required.filter(reopenedAgain).map((entry) => String(objectOf(entry)?.key));
    const detail = `The repair after review round ${String(before.round)} changed nothing, and the next review kept ${kept.join(", ")} open.`;
    return { kind: "stop", reason: "disagreement", detail };
  }
  if (reviews.length < 3) return null;
  const [first, second, third] = reviews.slice(-3).map(requiredKeysOf);
  const stuck = third.filter((key) => typeof key === "string" && first.includes(key) && second.includes(key));
  if (stuck.length > 0) {
    const detail = `${stuck.join(", ")} stayed required in each of the last 3 review rounds.`;
    return { kind: "stop", reason: "not-converging", detail };
  }
  return settlingStop(reviews);
};

const reviewOrCapture = (worktree: string, prepared: Prepared, previous: StepAction | null): Next => {
  const tree = treeHash(prepared.gate.root);
  const state = tree === null ? null : captureStateOf(worktree, prepared.launch.base, tree, prepared.stored);
  if (state === null || state.decision === "reused" || state.decision === "not_required") return { kind: "call", action: "review" };
  if (state.decision === "no_playwright") return { kind: "call", action: previous === "capture" ? "review" : "capture" };
  const { failed } = state;
  if (failed === null) return { kind: "call", action: "capture" };
  if (objectOf(listOf(prepared.stored, "continues").at(-1))?.capture === failed.n) {
    const detail = `Capture ${String(failed.n)} failed on the working tree ${String(failed.tree)}, and the implementing session changed nothing after it. See last_capture.log_tail in launch.ts inspect. Call capture directly to try again.`;
    return { kind: "stop", reason: "capture-failed", detail };
  }
  return { kind: "call", action: "continue" };
};

const reviewOrContinue = (worktree: string, prepared: Prepared, previous: StepAction | null): Next => {
  const { gate, stored } = prepared;
  const state = worktreeStateOf(worktree, stored, prepared.launch);
  if (state.done) return reviewOrCapture(worktree, prepared, previous);
  if (state.unreadable) return { kind: "stop", reason: "not-done", detail: state.detail };
  const last = objectOf(listOf(stored, "continues").at(-1));
  if (last !== null && last.done === false && last.tree === treeHash(gate.root)) {
    const detail = `continue round ${String(last.round)} ended with the change still not committed onto its target commit, and the working tree has not changed since. Call continue directly to try again.`;
    return { kind: "stop", reason: "not-done", detail };
  }
  return { kind: "call", action: "continue" };
};

export const nextOf = (worktree: string, prepared: Prepared | null, run?: { previous: StepAction | null }): Next => {
  if (prepared === null) return { kind: "stop", reason: "not-prepared", detail: notPrepared(worktree) };
  const { gate, stored, launch } = prepared;
  if (implementStateOf(stored) !== "finished") return { kind: "call", action: "implement" };
  if (readDigestOf(stored) !== launch.issue_digest) return { kind: "call", action: "reread" };
  const failed = failedCheckOf(stored);
  if (failed !== null) {
    const unfinished = failed.action === undefined && objectOf(listOf(stored, "continues").at(-1))?.done === false;
    if (run && (failed.action === "continue" || unfinished || checkCommandOf(worktree) === null)) {
      return { kind: "stop", ...checkFailure(worktree, failed) };
    }
    return { kind: "call", action: "continue" };
  }
  const toReview = () => reviewOrContinue(worktree, prepared, run?.previous ?? null);
  const current = currentReviewOf(stored);
  if (current === null) return toReview();
  if (repairAnswering(stored, current.round) !== null) return toReview();
  if (treeHash(gate.root) !== current.tree) return toReview();
  if (current.issue_digest !== launch.issue_digest) return toReview();
  if (current.required.length === 0) {
    const changed = issueChange(launch, worktree);
    return changed === null ? { kind: "done" } : { kind: "stop", ...changed };
  }
  return convergenceStop(stored, current) ?? { kind: "call", action: "repair" };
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

const totalOf = (provider: Provider, steps: Record<string, unknown>[]) => {
  const cost = steps.reduce((sum, step) => sum + countOf(step.cost_usd), 0);
  return countsTokens(provider)
    ? { usage: steps.reduce<Usage>((sum, step) => addUsage(sum, step.usage), NO_USAGE), cost_usd: cost }
    : { cost_usd: cost };
};

export const runProviderOf = (call: WorktreeCall, stored = preparedAt(call.worktree)?.stored ?? {}): Provider =>
  recordedProviderOf(stored) ?? chosenProviderOf(call.provider);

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
  const findings = new Map<string, { key: string; kind: string; location: unknown; problem: unknown }>();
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
        const item = { key, kind, location: finding?.location, problem: finding?.problem };
        findings.set(key, item);
        const matches = treated?.out_of_scope ?? next.get(key)?.out_of_scope;
        if (Array.isArray(matches) && matches.length) outside.set(key, { ...item, kind: "out-of-scope", round, matches });
      }
    }
    for (const [key, entry] of next) {
      if (findings.has(key)) continue;
      gap("findings", key);
      findings.set(key, { key, kind: "required", location: entry?.location, problem: entry?.problem });
    }
    required = next.keys();
  }
  return { unresolved: reviews.length ? [...findings.values(), ...outside.values()] : null, review_gaps: gaps };
};

const reviewCheckOf = (tree: unknown, check: Record<string, unknown> | null, capture: Record<string, unknown> | null) => {
  if (!nonEmpty(tree) || !nonEmpty(check?.tree) || check?.outcome !== "passed" || check.exit_code !== 0) return null;
  if (check.tree === tree) return "passed";
  return capture?.outcome === "passed" && capture.tree === check.tree && capture.installed === tree
    ? "before-capture" : null;
};

export const inspect = ({ worktree }: WorktreeCall): Result => {
  const prepared = preparedAt(worktree);
  if (!prepared) return stopped("inspect", "not-prepared", notPrepared(worktree));
  const { stored, launch, launchPath } = prepared;
  const lastCheck = lastCheckOf(stored);
  const lastCapture = objectOf(listOf(stored, "captures").at(-1));
  return {
    action: "inspect", ok: true, launch_file: launchPath, branch: launch.branch, base: launch.base,
    reviews: stored.reviews ?? null, filed: stored.filed ?? null, ...unresolvedOf(stored),
    implement_reply: objectOf(stored.implement)?.reply ?? null,
    latest_reply: lastReplyOf(stored),
    last_check: lastCheck,
    last_capture: lastCapture,
    review_check: reviewCheckOf(currentReviewOf(stored)?.tree, lastCheck, lastCapture),
  };
};

const reportFieldOf = (stored: Record<string, unknown>): Record<string, string> | null => {
  const reply = lastReplyOf(stored);
  if (reply === null) return null;
  const report = reportOf(reply);
  return report === null ? { reply } : { cannot_reach: report.cannot_reach, better_approach: report.better_approach };
};

export const runFields = (
  worktree: string, steps: Record<string, unknown>[], provider: Provider, stored: Record<string, unknown> = preparedAt(worktree)?.stored ?? {},
): Record<string, unknown> => {
  const current = currentReviewOf(stored);
  return {
    verdict: current?.verdict ?? null,
    required: current?.required ?? [],
    report: reportFieldOf(stored),
    rounds: listOf(stored, "reviews").length,
    steps,
    provider,
    ...totalOf(provider, steps),
    launch_file: launchFileOf(worktree),
  };
};

const runOutput = (worktree: string, steps: Record<string, unknown>[], provider: Provider, stop: Next | null, stored?: Record<string, unknown>): Result => {
  const fields = runFields(worktree, steps, provider, stored);
  return stop?.kind === "stop" ? stopped("run", stop.reason, stop.detail, fields) : { action: "run", ok: true, ...fields };
};

const progressOf = (provider: Provider, step: Record<string, unknown>, steps: Record<string, unknown>[]): Record<string, unknown> => {
  const total = totalOf(provider, steps);
  return countsTokens(provider) ? { ...step, total_usage: total.usage } : { ...step, total_cost_usd: total.cost_usd };
};

export const runRounds = async (call: WorktreeCall): Promise<Result> => {
  const { worktree, model, effort } = call;
  let prepared = preparedAt(worktree);
  const stored = prepared?.stored ?? {};
  const provider = providerOf(call, stored);
  if (typeof provider !== "string") return stopped("run", provider.reason, provider.detail, runFields(worktree, [], runProviderOf(call, stored), stored));
  const childCall: ChildCall = { worktree, model, effort, fresh: false, provider };
  const steps: Record<string, unknown>[] = [];
  let previous: StepAction | null = null;
  for (;;) {
    const next = nextOf(worktree, prepared, { previous });
    if (next.kind !== "call") return runOutput(worktree, steps, provider, next, prepared?.stored ?? {});
    if (next.action === previous) {
      const detail = `${previous} succeeded without advancing launch.json, and the next step would call ${previous} again.`;
      return runOutput(worktree, steps, provider, { kind: "stop", reason: "no-progress", detail });
    }
    previous = next.action;
    const { run, advanceOn } = stepsByAction[next.action];
    const result = await run(childCall);
    if (next.action === "continue" && result.reason === "check-failed" && result.round === undefined) {
      return runOutput(worktree, steps, provider, { kind: "stop", reason: result.reason, detail: String(result.detail) });
    }
    const step = stepOf(provider, next.action, result);
    steps.push(step);
    process.stderr.write(`${JSON.stringify(progressOf(provider, step, steps))}\n`);
    if (!result.ok && !advanceOn.some((reason) => reason === result.reason)) {
      return runOutput(worktree, steps, provider, { kind: "stop", reason: String(result.reason), detail: String(result.detail) });
    }
    prepared = preparedAt(worktree);
  }
};
