/// <reference types="node" />
import { isDeepStrictEqual } from "node:util";
import { type SpawnSyncReturns } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import { accessSync, closeSync, constants, existsSync, lstatSync, openSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDraftOf, viewIssue, type ViewedIssue } from "../../_lib/issue.ts";
import { BRANCH_NAME, fixAccess, nonEmpty, objectOf, oneLine, outputOf, repositoryInfoOf, runQuiet } from "../../_lib/repository.ts";
export { nonEmpty, objectOf, oneLine, outputOf, parseObject, REMOTE, remoteProblem, runQuiet } from "../../_lib/repository.ts";
import { type GateLocation, gateLocation, LAUNCH_FILE, readJson } from "../../_lib/gate_record.ts";
import { designOf, fingerprint, type Scene } from "./design-plan.ts";
import { type Holding } from "./holders.ts";

const DIGEST = /^[0-9a-f]{64}$/;

export const ASSESSED = ["code", "requirements", "tests", "documentation"] as const;

export const SIDES = ["self", "independent"] as const;

export type Side = (typeof SIDES)[number];

type Action = "start" | "resume" | "ask" | "retry" | "scoping" | "report" | "verify";
export const guide = (action: Action, instruction: string, args?: string[]) => ({ action, instruction, args });
export type Problem = { reason: string; detail: string; diagnostic?: Record<string, unknown>; next?: ReturnType<typeof guide> };
export type Result = Record<string, unknown> & { ok: boolean; diagnostic?: Problem["diagnostic"]; next?: Problem["next"] };
export const resumeWith = (worktree: string, instruction = "同じ worktree で再開する。", ...args: string[]) =>
  guide("resume", instruction, ["resume", worktree, ...args]);
export type Recovery = "review" | "repair" | "continue" | "capture" | "fresh" | "published";
export const recoverWith = (worktree: string, step: Recovery, instruction: string, action: "ask" | "verify" | "resume" = "ask", ...flags: string[]) =>
  guide(action, instruction, ["resume", worktree, "--recover", step, ...flags]);
export const designGuide = "SKILL.md の「デザイン比較」に従う。";
export const retryRead = guide("retry", "対象・認証・通信と応答を確認し、原因を解消してから呼び直す。");
export const retryCommit = (worktree: string) => resumeWith(worktree, "Git の出力を人に示し、原因解消後に再開して commit をやり直す。");

export interface Restrictions {
  capture_required?: boolean;
  no_publish?: boolean;
  check_required?: boolean;
}

export interface Launch extends Restrictions {
  design?: Scene[];
  issue: number;
  repository: string;
  branch: string;
  base: string;
  base_branch: string;
  issue_digest: string;
}

export const stopped = (action: string, { reason, detail, diagnostic, next }: Problem, extra: Record<string, unknown> = {}): Result => ({
  action,
  ok: false,
  ...extra,
  reason,
  detail,
  ...(diagnostic && { diagnostic }),
  next: next ?? guide("ask", "状態を変えず、detail を人に示して判断を待つ。"),
});

export const STDERR_LIMIT = 500;

export const stderrOf = (run: SpawnSyncReturns<string>): string =>
  oneLine(`${run.stderr ?? ""} ${run.error?.message ?? ""}`).slice(0, STDERR_LIMIT);

export const msFromEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const proofTimeoutMs = (): number => msFromEnv("LAUNCH_PROOF_TIMEOUT_MS", 120_000);

export const isDigest = (value: unknown): value is string => typeof value === "string" && DIGEST.test(value);

export const listOf = (stored: Record<string, unknown>, name: string): unknown[] => (Array.isArray(stored[name]) ? stored[name] : []);

export const lastOf = (stored: Record<string, unknown>, name: string) => objectOf(listOf(stored, name).at(-1));

export const placeJson = (path: string, value: unknown, spaces?: number, mode?: number): void => {
  const text = `${JSON.stringify(value, null, spaces)}\n`;
  const temp = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", mode);
  try {
    try {
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
};

export const writeLaunch = (path: string, value: unknown): void => {
  const target = lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ? realpathSync(path) : path;
  const prior = statSync(target, { throwIfNoEntry: false });
  if (prior) accessSync(target, constants.W_OK);
  placeJson(target, value, 2, prior && (prior.mode & 0o777));
};

export const gateAt = (worktree: string): GateLocation | null => (existsSync(worktree) ? gateLocation(worktree) : null);

export const openIssueOf = (issue: number, repository: string, repo: string, purpose?: "start"): { found: ViewedIssue; type: string; design?: Scene[] } | Problem => {
  const found = viewIssue(issue, repository, repo, purpose);
  if (typeof found === "string") return { reason: "issue-unreadable", next: retryRead, detail: found };
  const draft = openDraftOf(issue, found);
  if (!("reason" in draft)) {
    try {
      return { found, type: draft.type, design: designOf(String(found.body)) };
    } catch (error) {
      return { reason: "invalid-design", detail: String(error), next: guide("scoping", designGuide) };
    }
  }
  const instruction = draft.reason === "issue-not-open" ? "再オープンするか人に確認する。" : "題・本文の修正を人と合意する。";
  return { ...draft, next: guide("scoping", instruction) };
};

export const sha256 = (data: string | Buffer) => hash("sha256", data);

export const digestOf = ({ title, body, state }: Record<string, unknown>): string =>
  sha256(JSON.stringify([title, body, state]));

export const agreedIssueOf = ({ issue, repository, issue_digest, base, design }: Launch, worktree: string, purpose?: "start" | "inspect"): { found: ViewedIssue } | Problem => {
  const found = viewIssue(issue, repository, worktree, purpose === "start" ? purpose : undefined);
  if (typeof found === "string") return { reason: "issue-unreadable", next: retryRead, detail: found };
  let designChanged = true;
  let invalid: Problem | undefined;
  try {
    designChanged = !isDeepStrictEqual(designOf(String(found.body)), design);
  } catch (error) {
    invalid = { reason: "invalid-design", detail: String(error), next: guide("scoping", designGuide) };
  }
  if (!designChanged && digestOf(found) === issue_digest) return { found };
  if (purpose !== "inspect") {
    const prepared = preparedAt(worktree);
    if (prepared && prepared.launch.base === base && prepared.launch.issue_digest === issue_digest) {
      const { stored, launchPath } = prepared;
      const record = objectOf(stored.verification);
      if (record?.history || record?.patch || record?.rejectedDrafts) writeLaunch(launchPath, {
        ...stored, agreement_generation: Number(stored.agreement_generation ?? 0) + 1,
        verification: { base, invalidated_digest: issue_digest },
      });
    }
  }
  if (invalid) return invalid;
  const detail = `The title, body, or state of Issue #${issue} of ${repository} changed after the agreed version was recorded.`;
  const next = found.state === "OPEN" ? guide("verify", "変更に合意済みなら start から再開する。未合意なら /scoping に戻す。")
    : guide("scoping", "再オープンするか人に確認する。");
  return { reason: "requirements-changed", diagnostic: { issue, state: found.state, design_changed: designChanged }, next, detail };
};

const publishedCommitOf = (stored: Record<string, unknown>): string | null => {
  const published = lastOf(stored, "publications")?.commit;
  return nonEmpty(published) ? published : null;
};

export const commitOntoOf = (stored: Record<string, unknown>, { base }: Launch): string => publishedCommitOf(stored) ?? base;

export const uncommittedOf = (worktree: string): string | { unreadable: string } => {
  const status = runQuiet("git", ["status", "--porcelain"], worktree);
  if (status.status !== 0) return { unreadable: outputOf(status) };
  return status.stdout.trim();
};

export const commitAll = (worktree: string, onto: string, message: string): Problem | null => {
  const head = runQuiet("git", ["rev-parse", "HEAD"], worktree);
  if (head.status !== 0) return { reason: "commit-failed", next: retryCommit(worktree), detail: outputOf(head) };
  const commit = head.stdout.trim() === onto ? ["commit", "-m", message] : ["commit", "--amend", "--no-edit"];
  for (const args of [["add", "-A"], commit]) {
    const ran = runQuiet("git", args, worktree);
    if (ran.status !== 0) return { reason: "commit-failed", next: retryCommit(worktree), detail: outputOf(ran) };
  }
  return null;
};

export type WorktreeState = { done: true; head: string } | { done: false; unreadable: boolean; detail: string; restackOnto?: string };

const unreadableOf = (worktree: string, output: string): WorktreeState => ({
  done: false,
  unreadable: true,
  detail: `git could not read the state of the worktree ${worktree}: ${output}`,
});

export const worktreeStateOf = (worktree: string, stored: Record<string, unknown>, launch: Launch): WorktreeState => {
  const uncommitted = uncommittedOf(worktree);
  if (typeof uncommitted !== "string") return unreadableOf(worktree, uncommitted.unreadable);
  if (uncommitted !== "") {
    const short = runQuiet("git", ["status", "--short"], worktree);
    const shown = short.status === 0 ? oneLine(short.stdout) : oneLine(uncommitted);
    return { done: false, unreadable: false, detail: `The worktree ${worktree} has uncommitted changes: ${shown}` };
  }
  const listed = runQuiet("git", ["rev-list", "--parents", "-n", "1", "HEAD"], worktree);
  if (listed.status !== 0) return unreadableOf(worktree, outputOf(listed));
  const [head, ...parents] = listed.stdout.trim().split(/\s+/);
  if (!head) return unreadableOf(worktree, `git rev-list printed no commit for HEAD: ${outputOf(listed)}`);
  const published = publishedCommitOf(stored);
  const onto = published ?? launch.base;
  if (head === published || (parents.length === 1 && parents[0] === onto)) return { done: true, head };
  const detail =
    head === onto
      ? `HEAD of the worktree ${worktree} is ${head}, the commit to stack the change on, so the change is not committed.`
      : `HEAD of the worktree ${worktree} is ${head}, which is neither the commit to stack the change on (${onto}) nor a single commit on top of it.`;
  return { done: false, unreadable: false, detail, restackOnto: head === onto ? undefined : onto };
};

export const notDoneOf = (worktree: string, state: WorktreeState, canContinue = true): Problem | null =>
  state.done ? null : { reason: "not-done", detail: state.detail, next: canContinue && !state.unreadable ? resumeWith(worktree) : undefined };

const PUSH_PERMISSIONS = ["ADMIN", "MAINTAIN", "WRITE"];

export const publishTargetOf = (repository: string, repo: string): { defaultBranch: string } | Problem => {
  const info = repositoryInfoOf(repository, repo);
  if ("reason" in info) return info;
  const { viewerPermission, defaultBranch } = info;
  if (typeof viewerPermission !== "string" || !PUSH_PERMISSIONS.includes(viewerPermission)) {
    const permission = typeof viewerPermission === "string" && viewerPermission !== "" ? viewerPermission : "unknown";
    return { reason: "no-permission", next: fixAccess, detail: `The permission of the gh user on ${repository} is ${permission}, which cannot push.` };
  }
  if (typeof defaultBranch === "string" && BRANCH_NAME.test(defaultBranch)) return { defaultBranch };
  return { reason: "repo-unreadable", next: fixAccess, detail: `gh returned no default branch name for the repository ${repository}: ${info.output}` };
};

const launchOf = (value: unknown): Launch | null => {
  const fields = objectOf(value);
  if (!fields) return null;
  const { issue, repository, branch, base, base_branch, issue_digest } = fields;
  if (!Number.isInteger(issue) || !nonEmpty(repository) || !nonEmpty(branch) || !nonEmpty(base) || !nonEmpty(base_branch)) return null;
  if (!isDigest(issue_digest)) return null;
  const session = objectOf(fields.implement)?.session_id;
  if ((fields.provider !== undefined || nonEmpty(session)) && !isProvider(fields.provider)) return null;
  if (nonEmpty(session) && fields.provider !== "claude" && implementStateOf(fields) === "finished" &&
      !objectOf(objectOf(fields.thread_usage)?.[session])) return null;
  const check = lastOf(fields, "checks");
  if (check?.outcome === "failed" && !nonEmpty(check.action)) return null;
  const restrictions: Restrictions = {};
  for (const key of ["no_publish", "check_required", "capture_required"] as const) {
    if (fields[key] !== undefined && typeof fields[key] !== "boolean") return null;
    if (fields[key]) restrictions[key] = true;
  }
  const design = fields.design;
  if (design !== undefined && (!Array.isArray(design) || !design.length || fields.design_digest !== fingerprint(design))) return null;
  if (design === undefined && fields.design_digest !== undefined) return null;
  return { ...restrictions, ...(design && { design }), issue: issue as number, repository, branch, base, base_branch, issue_digest };
};

export type Provider = "claude" | "codex" | "agy";

const PROVIDERS: readonly Provider[] = ["claude", "codex", "agy"];

export const isProvider = (value: unknown): value is Provider => PROVIDERS.includes(value as Provider);

export interface WorktreeCall {
  runId?: string;
  restrictions?: Restrictions;
  bodyDigest?: string;
  mediaChecked?: string;
  worktree: string;
  model?: string;
  effort?: string;
  fresh?: boolean;
  provider?: Provider;
}

export type ChildCall = WorktreeCall & { provider: Provider };

export interface Prepared {
  gate: GateLocation;
  launchPath: string;
  stored: Record<string, unknown>;
  launch: Launch;
}

export const preparedAt = (worktree: string): Prepared | null => {
  const gate = gateAt(worktree);
  const launchPath = gate ? join(gate.dir, LAUNCH_FILE) : "";
  const stored = gate ? objectOf(readJson(launchPath)) : null;
  const launch = launchOf(stored);
  return gate && stored && launch ? { gate, launchPath, stored, launch } : null;
};

export const notPrepared = (worktree: string): Problem => ({
  reason: "not-prepared",
  detail: `${worktree} has no launch.json that prepare wrote.`,
  next: guide("verify", "初回なら start から。既存作業の記録が読めない場合は再作成せず人に示す。"),
});

type ImplementState = "none" | "unfinished" | "finished";

export const implementStateOf = (stored: Record<string, unknown>): ImplementState => {
  const record = objectOf(stored.implement);
  if (!nonEmpty(record?.session_id)) return "none";
  return typeof record?.at === "string" ? "finished" : "unfinished";
};

export const finishedSessionOf = (stored: Record<string, unknown>): string | null =>
  implementStateOf(stored) === "finished" ? (objectOf(stored.implement)?.session_id as string) : null;

const notImplemented = (worktree: string, stored: Record<string, unknown>): string =>
  implementStateOf(stored) === "none"
    ? `launch.json of ${worktree} has no implement.session_id.`
    : `The implementing session of ${worktree} has not finished. Use launch.ts resume <worktree>.`;

export const recordedProviderOf = (stored: Record<string, unknown>): Provider | null =>
  isProvider(stored.provider) ? stored.provider : null;

const providerFromEnv = (): Provider => {
  if ((process.env.CODEX_THREAD_ID ?? "") !== "") return "codex";
  return (process.env.ANTIGRAVITY_CONVERSATION_ID ?? "") !== "" ? "agy" : "claude";
};

export const chosenProviderOf = (given: Provider | undefined): Provider => given ?? providerFromEnv();

export const providerOf = (call: WorktreeCall, stored: Record<string, unknown>): Provider | Problem => {
  const recorded = recordedProviderOf(stored);
  if (recorded === null) return chosenProviderOf(call.provider);
  if (call.provider === undefined || call.provider === recorded) return recorded;
  const detail = `launch.json of ${call.worktree} records the provider ${recorded}, and --provider asks for ${call.provider}.`;
  return { reason: "provider-mismatch", next: recoverWith(call.worktree, "fresh", "通常は記録と異なる --provider を外して再開する。人が記録破棄と provider 変更を選んだ場合だけ next.args を使う。", "ask", "--provider", call.provider), detail };
};

export const implementedAt = (worktree: string): (Prepared & { implemented: string }) | Problem => {
  const prepared = preparedAt(worktree);
  if (prepared === null) return notPrepared(worktree);
  const implemented = finishedSessionOf(prepared.stored);
  if (implemented === null) return { reason: "not-implemented", next: resumeWith(worktree), detail: notImplemented(worktree, prepared.stored) };
  return { ...prepared, implemented };
};

export let holding: Holding | null = null;

export const setHolding = (held: Holding | null): void => {
  holding = held;
};

export const isPositiveSafeInteger = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
