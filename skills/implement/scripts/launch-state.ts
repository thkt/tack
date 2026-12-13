/// <reference types="node" />
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { issueDraftOf } from "../../_lib/issue.ts";
import { type GateLocation, gateLocation, LAUNCH_FILE, readJson } from "../../_lib/gate_record.ts";
import { type Holding } from "./holders.ts";

const DIGEST = /^[0-9a-f]{64}$/;

export const ASSESSED = ["code", "requirements", "tests", "documentation"] as const;

export const SIDES = ["self", "independent"] as const;

export type Side = (typeof SIDES)[number];

type Action = "start" | "resume" | "ask" | "retry" | "scoping" | "report" | "verify";
export const guide = (action: Action, instruction: string, args?: string[]) => ({ action, instruction, args });
export type Problem = { reason: string; detail: string; next?: ReturnType<typeof guide> };
export type Result = Record<string, unknown> & { ok: boolean; next?: Problem["next"] };
export const resumeWith = (worktree: string, instruction = "同じ worktree で再開する。", ...args: string[]) =>
  guide("resume", instruction, ["resume", worktree, ...args]);
export type Recovery = "review" | "repair" | "continue" | "capture" | "fresh" | "published";
export const recoverWith = (worktree: string, step: Recovery, instruction: string, action: "ask" | "verify" | "resume" = "ask", ...flags: string[]) =>
  guide(action, instruction, ["resume", worktree, "--recover", step, ...flags]);
export const retryRead = guide("retry", "対象・認証・通信と応答を確認し、原因を解消してから呼び直す。");
export const retryCommit = (worktree: string) => resumeWith(worktree, "Git の出力を人に示し、原因解消後に再開して commit をやり直す。");

export interface Restrictions {
  capture_required?: boolean;
  no_publish?: boolean;
  check_required?: boolean;
}

export interface Launch extends Restrictions {
  issue: number;
  repository: string;
  branch: string;
  base: string;
  base_branch: string;
  issue_digest: string;
}

export const stopped = (action: string, { reason, detail, next }: Problem, extra: Record<string, unknown> = {}): Result => ({
  action,
  ok: false,
  ...extra,
  reason,
  detail,
  next: next ?? guide("ask", "状態を変えず、detail を人に示して判断を待つ。"),
});

export const oneLine = (text: string): string => text.trim().replace(/\s+/g, " ");

export const outputOf = (run: SpawnSyncReturns<string>): string =>
  oneLine(`${run.stdout ?? ""} ${run.stderr ?? ""} ${run.error?.message ?? ""}`);

export const STDERR_LIMIT = 500;

export const stderrOf = (run: SpawnSyncReturns<string>): string =>
  oneLine(`${run.stderr ?? ""} ${run.error?.message ?? ""}`).slice(0, STDERR_LIMIT);

export const runQuiet = (file: string, args: string[], cwd: string): SpawnSyncReturns<string> =>
  spawnSync(file, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

export const msFromEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

const INSTALL_BY_LOCKFILE: [string, string, string[]][] = [
  ["bun.lock", "bun", ["install", "--frozen-lockfile", "--ignore-scripts"]],
  ["package-lock.json", "npm", ["ci", "--ignore-scripts"]],
];

export const runnerOf = (worktree: string, files?: readonly string[]): { file: string; install: string[] } | null => {
  const found = INSTALL_BY_LOCKFILE.find(([lockfile]) => files ? files.includes(lockfile) : existsSync(join(worktree, lockfile)));
  return found === undefined ? null : { file: found[1], install: found[2] };
};

export const proofTimeoutMs = (): number => msFromEnv("LAUNCH_PROOF_TIMEOUT_MS", 120_000);

export const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

export const objectOf = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

export const parseObject = (text: string): Record<string, unknown> | null => {
  try {
    return objectOf(JSON.parse(text));
  } catch {
    return null;
  }
};

export const isDigest = (value: unknown): value is string => typeof value === "string" && DIGEST.test(value);

export const listOf = (stored: Record<string, unknown>, name: string): unknown[] => (Array.isArray(stored[name]) ? stored[name] : []);

export const writeLaunch = (path: string, value: unknown): void => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

export const gateAt = (worktree: string): GateLocation | null => (existsSync(worktree) ? gateLocation(worktree) : null);

type ViewedIssue = Record<string, unknown> & { title: string; state: string };

export const viewIssue = (issue: number, repository: string, fields: string, cwd: string): ViewedIssue | string => {
  const viewed = runQuiet("gh", ["issue", "view", String(issue), "--repo", repository, "--json", fields], cwd);
  const found = viewed.status === 0 ? parseObject(viewed.stdout) : null;
  if (!found || typeof found.title !== "string" || typeof found.state !== "string") {
    return `gh could not read Issue #${issue} of ${repository}: ${outputOf(viewed)}`;
  }
  return found as ViewedIssue;
};

export const openIssueOf = (issue: number, repository: string, repo: string, comments = false): { found: ViewedIssue; type: string } | Problem => {
  const found = viewIssue(issue, repository, comments ? "number,title,body,state,url,comments" : "number,title,body,state", repo);
  if (typeof found === "string") return { reason: "issue-unreadable", next: retryRead, detail: found };
  if (found.state !== "OPEN") return { reason: "issue-not-open", next: guide("scoping", "再オープンするか人に確認する。"), detail: `Issue #${issue} is ${found.state}, not OPEN.` };
  const draft = issueDraftOf(found.title, found.body);
  return "reason" in draft ? { ...draft, next: guide("scoping", "題・本文の修正を人と合意する。") } : { found, type: draft.type };
};

export const digestOf = ({ title, body, state }: Record<string, unknown>): string =>
  createHash("sha256").update(JSON.stringify([title, body, state])).digest("hex");

export const agreedIssueOf = ({ issue, repository, issue_digest }: Launch, worktree: string): { found: ViewedIssue } | Problem => {
  const found = viewIssue(issue, repository, "title,body,state", worktree);
  if (typeof found === "string") return { reason: "issue-unreadable", next: retryRead, detail: found };
  if (digestOf(found) === issue_digest) return { found };
  const detail = `The title, body, or state of Issue #${issue} of ${repository} changed after the agreed version was recorded.`;
  return { reason: "requirements-changed", next: guide("verify", "Issue が OPEN で変更に合意済みなら start から合意を確認して再開。他は /scoping に戻す。"), detail };
};

const publishedCommitOf = (stored: Record<string, unknown>): string | null => {
  const publications = listOf(stored, "publications");
  const published = objectOf(publications[publications.length - 1])?.commit;
  return nonEmpty(published) ? published : null;
};

export const commitOntoOf = (stored: Record<string, unknown>, { base }: Launch): string => publishedCommitOf(stored) ?? base;

export interface HeadShape {
  head: string;
  parents: string[];
}

export const headShapeOf = (worktree: string): HeadShape | string => {
  const listed = runQuiet("git", ["rev-list", "--parents", "-n", "1", "HEAD"], worktree);
  if (listed.status !== 0) return outputOf(listed);
  const [head, ...parents] = listed.stdout.trim().split(/\s+/);
  return nonEmpty(head) ? { head, parents } : `git rev-list printed no commit for HEAD: ${outputOf(listed)}`;
};

export const isStackedOn = ({ head, parents }: HeadShape, onto: string): boolean => head === onto || (parents.length === 1 && parents[0] === onto);

export const uncommittedOf = (worktree: string): string | { unreadable: string } => {
  const status = runQuiet("git", ["status", "--porcelain"], worktree);
  if (status.status !== 0) return { unreadable: outputOf(status) };
  return status.stdout.trim();
};

export const commitAll = (worktree: string, onto: string, message: () => string | Problem): Problem | null => {
  const head = runQuiet("git", ["rev-parse", "HEAD"], worktree);
  if (head.status !== 0) return { reason: "commit-failed", next: retryCommit(worktree), detail: outputOf(head) };
  const said = head.stdout.trim() === onto ? message() : null;
  if (said !== null && typeof said !== "string") return said;
  for (const args of [["add", "-A"], said === null ? ["commit", "--amend", "--no-edit"] : ["commit", "-m", said]]) {
    const ran = runQuiet("git", args, worktree);
    if (ran.status !== 0) return { reason: "commit-failed", next: retryCommit(worktree), detail: outputOf(ran) };
  }
  return null;
};

type WorktreeState = { done: true; head: string } | { done: false; unreadable: boolean; detail: string };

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
  const shape = headShapeOf(worktree);
  if (typeof shape === "string") return unreadableOf(worktree, shape);
  const published = publishedCommitOf(stored);
  const onto = published ?? launch.base;
  const { head, parents } = shape;
  if (head === published || (parents.length === 1 && parents[0] === onto)) return { done: true, head };
  const detail =
    head === onto
      ? `HEAD of the worktree ${worktree} is ${head}, the commit to stack the change on, so the change is not committed.`
      : `HEAD of the worktree ${worktree} is ${head}, which is neither the commit to stack the change on (${onto}) nor a single commit on top of it.`;
  return { done: false, unreadable: false, detail };
};

export const notDoneOf = (worktree: string, stored: Record<string, unknown>, launch: Launch, canContinue = true): Problem | null => {
  const state = worktreeStateOf(worktree, stored, launch);
  return state.done ? null : { reason: "not-done", detail: state.detail, next: canContinue && !state.unreadable ? resumeWith(worktree) : undefined };
};

const REMOTE_LINE = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/;
const GITHUB_URL = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/;
const PUSH_PERMISSIONS = ["ADMIN", "MAINTAIN", "WRITE"];
const BRANCH_NAME = /^\w[\w./-]*$/;

export const REMOTE = "origin";

const remoteRepositoryOf = (repo: string): string | null => {
  const listed = runQuiet("git", ["-C", repo, "remote", "-v"], repo);
  const lines = (listed.status === 0 ? listed.stdout : "")
    .split("\n")
    .map((line) => REMOTE_LINE.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null && match[1] === REMOTE);
  const kinds = new Set(lines.map((match) => match[3]));
  const names = new Set(lines.map((match) => GITHUB_URL.exec(match[2])?.[1]));
  const [name] = names;
  return kinds.has("fetch") && kinds.has("push") && names.size === 1 && name !== undefined ? name : null;
};


const fixAccess = guide("ask", "remote URL、gh の host・認証と権限を人に確認する。別の主体に切り替えない。");

export const remoteRepository = (repo: string): { repository: string } | Problem => {
  const host = (process.env.GH_HOST ?? "").trim();
  if (host !== "" && host !== "github.com") {
    return { reason: "gh-host", next: fixAccess, detail: `GH_HOST points at ${host}. launch.ts handles only github.com.` };
  }
  const repository = remoteRepositoryOf(repo);
  if (repository !== null) return { repository };
  const detail = `The fetch and push URLs of remote ${REMOTE} in ${repo} do not all point at one repository on github.com. Fix the remote.`;
  return { reason: "remote-mismatch", next: fixAccess, detail };
};

export const remoteProblem = (repo: string, repository: string): Problem | null => {
  const found = remoteRepository(repo);
  if ("reason" in found) return found;
  if (found.repository === repository) return null;
  const detail = `The fetch and push URLs of remote ${REMOTE} in ${repo} point at ${found.repository}, not at ${repository} on github.com. Fix the remote.`;
  return { reason: "remote-mismatch", next: fixAccess, detail };
};

export const publishTargetOf = (repository: string, repo: string): { defaultBranch: string } | Problem => {
  const viewed = runQuiet("gh", ["repo", "view", repository, "--json", "nameWithOwner,viewerPermission,defaultBranchRef"], repo);
  const found = viewed.status === 0 ? parseObject(viewed.stdout) : null;
  if (!found || typeof found.nameWithOwner !== "string") {
    return { reason: "repo-unreadable", next: fixAccess, detail: `gh could not read the repository ${repository}: ${outputOf(viewed)}` };
  }
  const { nameWithOwner, viewerPermission } = found;
  if (nameWithOwner !== repository) {
    const detail = `GitHub names the repository ${nameWithOwner}, which differs from ${repository}, the repository that remote ${REMOTE} points at.`;
    return { reason: "repository-mismatch", next: fixAccess, detail };
  }
  if (typeof viewerPermission !== "string" || !PUSH_PERMISSIONS.includes(viewerPermission)) {
    const permission = typeof viewerPermission === "string" && viewerPermission !== "" ? viewerPermission : "unknown";
    return { reason: "no-permission", next: fixAccess, detail: `The permission of the gh user on ${repository} is ${permission}, which cannot push.` };
  }
  const defaultBranch = objectOf(found.defaultBranchRef)?.name;
  if (typeof defaultBranch === "string" && BRANCH_NAME.test(defaultBranch)) return { defaultBranch };
  return { reason: "repo-unreadable", next: fixAccess, detail: `gh returned no default branch name for the repository ${repository}: ${outputOf(viewed)}` };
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
  const check = objectOf(listOf(fields, "checks").at(-1));
  if (check?.outcome === "failed" && !nonEmpty(check.action)) return null;
  const restrictions: Restrictions = {};
  for (const key of ["no_publish", "check_required"] as const) {
    if (fields[key] !== undefined && typeof fields[key] !== "boolean") return null;
    if (fields[key]) restrictions[key] = true;
  }
  return { ...restrictions, issue: issue as number, repository, branch, base, base_branch, issue_digest, ...(fields.capture_required === true ? { capture_required: true } : {}) };
};

export type Provider = "claude" | "codex" | "agy";

export const PROVIDERS: readonly Provider[] = ["claude", "codex", "agy"];

export const isProvider = (value: unknown): value is Provider => PROVIDERS.includes(value as Provider);

export interface WorktreeCall {
  runId?: string;
  restrictions?: Restrictions;
  bodyDigest?: string;
  mediaChecked?: string;
  worktree: string;
  model: string | undefined;
  effort: string | undefined;
  fresh: boolean;
  provider: Provider | undefined;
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

export const notImplemented = (worktree: string, stored: Record<string, unknown>): string =>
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

export const isPositiveInteger = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;
