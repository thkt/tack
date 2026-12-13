/// <reference types="node" />
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git } from "../../_lib/gate_record.ts";
import { agreedIssueOf, ASSESSED, isDigest, isPositiveInteger, listOf, nonEmpty, notPrepared, objectOf, oneLine, outputOf, parseObject, type Prepared, preparedAt, type Problem, publishTargetOf, REMOTE, remoteProblem, type Result, runQuiet, STDERR_LIMIT, stderrOf, guide, runNext, retryRead, stopped, type WorktreeCall, worktreeStateOf, writeLaunch } from "./launch-state.ts";
import { quoteReferences } from "./quote.ts";
import { MEDIA_FILE } from "../harness/scripts/shared/media.ts";
import { captureStateOf } from "./capture.ts";
import { currentReviewOf, nextOf, publishedFieldsOf } from "./rounds.ts";

const parseArray = (text: string): unknown[] | null => {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

interface Publication {
  commit: string;
  number: number;
  url: string;
  bodyDigest: unknown;
}

const lastPublicationOf = ({ stored, launchPath }: Prepared): Publication | null | Problem => {
  const { publications } = stored;
  if (!Array.isArray(publications) || publications.length === 0) return null;
  const last = objectOf(publications[publications.length - 1]);
  if (last !== null && nonEmpty(last.commit) && isPositiveInteger(last.number) && nonEmpty(last.url)) {
    return { commit: last.commit, number: last.number, url: last.url, bodyDigest: last.body_digest };
  }
  const detail = `The last entry of publications in ${launchPath} lacks a commit, a positive integer number, or a url. launch.ts does not repair it.`;
  return { reason: "publications-unreadable", detail };
};

const actorOf = (worktree: string): string | Problem => {
  const user = runQuiet("gh", ["api", "user", "--jq", ".login"], worktree);
  if (user.status === 0 && nonEmpty(user.stdout)) return user.stdout.trim();
  return { reason: "no-actor", detail: "gh api user returned no login. Fix the gh authentication." };
};

const branchPullsOf = (worktree: string, repository: string, branch: string): Record<string, unknown>[] | Problem => {
  const owner = repository.slice(0, repository.indexOf("/"));
  const args = ["api", `repos/${repository}/pulls`, "--method", "GET", "-f", "state=open", "-f", `head=${owner}:${branch}`];
  const listed = runQuiet("gh", args, worktree);
  const pulls = listed.status === 0 ? parseArray(listed.stdout) : null;
  if (pulls === null) {
    const detail = `gh could not list the open pull requests of ${repository} for the branch ${branch}: ${outputOf(listed)}`;
    return { reason: "pulls-unreadable", next: retryRead, detail };
  }
  return pulls.map(objectOf).filter((pull): pull is Record<string, unknown> => {
    const head = objectOf(pull?.head);
    return head?.ref === branch && objectOf(head?.repo)?.full_name === repository;
  });
};

const urlOf = (pull: Record<string, unknown>): string => (typeof pull.html_url === "string" ? pull.html_url : "unknown");

const branchPullProblem = (worktree: string, repository: string, branch: string): Problem | null => {
  const pulls = branchPullsOf(worktree, repository, branch);
  if (!Array.isArray(pulls)) return pulls;
  const [found] = pulls;
  if (found === undefined) return null;
  return { reason: "branch-pr-exists", next: guide("verify", "今回作成した PR なら published。別の PR や作成者不明なら人に示す。"), detail: `An open pull request already uses the branch ${branch}: ${urlOf(found)}.` };
};

interface PublishFacts {
  prepared: Prepared;
  tree: string;
  head: string;
  last: Publication | null;
  actor: string;
}

const publishFactsOf = (worktree: string): PublishFacts | Problem => {
  const prepared = preparedAt(worktree);
  if (prepared === null) return notPrepared(worktree);
  const { stored, launch } = prepared;
  const next = nextOf(worktree, prepared);
  if (next.kind === "stop") return next;
  if (next.kind === "call") {
    const detail = `run would call ${next.action} next for ${worktree}, so the current working tree has no accepted review against the agreed Issue. Call run first.`;
    return { reason: "not-accepted", next: runNext, detail };
  }
  const state = worktreeStateOf(worktree, stored, launch);
  if (!state.done) return { reason: "not-done", detail: state.detail };
  const { head } = state;
  const last = lastPublicationOf(prepared);
  if (last !== null && "reason" in last) return last;
  const tree = git(["rev-parse", "--verify", "--quiet", `${head}^{tree}`], worktree);
  const reviewed = currentReviewOf(stored)?.tree;
  if (!tree || tree !== reviewed) {
    const detail = `Commit ${head} in ${worktree} does not match the reviewed tree ${String(reviewed)}. Leave the worktree and history unchanged and ask the user how to proceed.`;
    return { reason: "commit-mismatch", detail };
  }
  const remote = remoteProblem(worktree, launch.repository);
  if (remote !== null) return remote;
  const target = publishTargetOf(launch.repository, worktree);
  if ("reason" in target) return target;
  const actor = actorOf(worktree);
  if (typeof actor !== "string") return actor;
  return { prepared, tree, head, last, actor };
};

const publishFields = ({ prepared: { launch }, tree, actor, head: commit }: PublishFacts) => ({
  issue: launch.issue,
  repository: launch.repository,
  remote: REMOTE,
  base_branch: launch.base_branch,
  branch: launch.branch,
  base: launch.base,
  commit,
  tree,
  actor,
});

const differingOf = (pull: Record<string, unknown>, facts: PublishFacts, commit: string, requireDraft = true): string[] => {
  const differing: string[] = [];
  if (facts.last !== null && pull.number !== facts.last.number) differing.push("number");
  if (requireDraft && pull.draft !== true) differing.push("draft");
  if (objectOf(pull.user)?.login !== facts.actor) differing.push("author");
  if (headShaOf(pull) !== commit) differing.push("head");
  const base = objectOf(pull.base);
  if (base?.ref !== facts.prepared.launch.base_branch || objectOf(base?.repo)?.full_name !== facts.prepared.launch.repository) {
    differing.push("base");
  }
  return differing;
};

const sha256Of = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const headShaOf = (pull: Record<string, unknown>): unknown => objectOf(pull.head)?.sha;

const reviewBody = guide("body", "公開依頼なら Phase 3 手順 3 から本文を読み直し、確認した digest で publish。");

const selectedPullOf = (worktree: string, facts: PublishFacts): { pull: Record<string, unknown> } | Problem => {
  const { repository, branch } = facts.prepared.launch;
  const selected = branchPullsOf(worktree, repository, branch);
  if (!Array.isArray(selected)) return selected;
  if (selected.length === 0) {
    const recorded = facts.last === null ? "" : ` Recorded pull request: ${facts.last.url}.`;
    return { reason: "no-pr", next: facts.last ? guide("ask", "記録の PR URL を示し、再作成しない。") : reviewBody, detail: `No open pull request of ${repository} uses the branch ${branch}.${recorded}` };
  }
  if (selected.length > 1) {
    const detail = `${selected.length} open pull requests of ${repository} use the branch ${branch}: ${selected.map(urlOf).join(", ")}.`;
    return { reason: "several-prs", detail };
  }
  const [pull] = selected;
  if (!isPositiveInteger(pull.number) || !nonEmpty(pull.html_url)) {
    const detail = `gh listed an open pull request for the branch ${branch} that lacks a positive integer number or a non-empty html_url.`;
    return { reason: "pulls-unreadable", next: retryRead, detail };
  }
  return { pull };
};

const recordedPullOf = (worktree: string, facts: PublishFacts, last: Publication, action: "publish" | "ready"): { pull: Record<string, unknown> } | Problem => {
  const found = selectedPullOf(worktree, facts);
  if ("reason" in found) return found;
  const { pull } = found;
  if (action === "publish" && headShaOf(pull) === facts.head) {
    return { reason: "already-pushed", next: reviewBody, detail: `The pull request ${pull.html_url} already has the commit ${facts.head} as its head.` };
  }
  if (action === "ready" && typeof pull.draft !== "boolean") {
    return { reason: "pulls-unreadable", next: retryRead, detail: `Cannot determine whether ${last.url} is a draft.` };
  }
  const differing = differingOf(pull, facts, last.commit, action === "publish");
  if (differing.length > 0) return recordedMismatchOf(pull, differing);
  if (!isDigest(last.bodyDigest)) {
    return { reason: "publications-unreadable", next: guide("ask", "上書きしない。HEAD が公開済みで本文 digest だけが欠け、人が再照合を選んだ場合は published。"), detail: `Missing or invalid body digest for ${last.url}. Cannot verify the published body.` };
  }
  if (typeof pull.body === "string" && sha256Of(pull.body) === last.bodyDigest) return { pull };
  return bodyChangedOf(pull);
};

const recordedMismatchOf = (pull: Record<string, unknown>, differing: string[]): Problem => {
  const detail = `The pull request ${pull.html_url} differs from the publication launch.json records: ${differing.join(", ")}.`;
  return { reason: "pr-mismatch", detail };
};

const bodyChangedOf = (pull: Record<string, unknown>): Problem => {
  const detail = `The body of the pull request ${pull.html_url} changed after launch.ts recorded it. launch.ts does not overwrite a change someone else made. A human decides how to keep it.`;
  return { reason: "body-changed", detail };
};

const checksOf = (worktree: string, target: string[]): { name: string; bucket: string }[] | Problem => {
  const result = runQuiet("gh", ["pr", "checks", ...target, "--json", "name,state,bucket"], worktree);
  const none = result.stdout === "" && result.stderr.includes("no checks reported");
  const rows = none ? [] : parseArray(result.stdout);
  const unreadable = { reason: "pulls-unreadable", next: retryRead, detail: `gh could not read pull request checks: ${outputOf(result)}` };
  if (rows === null) return unreadable;
  if (rows.length === 0) return { reason: "no-checks", next: guide("report", "検査報告がないことを伝え、draft のまま終える。"), detail: "No checks have been reported for this pull request." };
  const checks = [];
  for (const row of rows) {
    const check = objectOf(row);
    if (typeof check?.name !== "string" || typeof check.bucket !== "string") return unreadable;
    if (!["pass", "fail", "pending", "cancel", "skipping"].includes(check.bucket)) return unreadable;
    checks.push({ name: check.name, bucket: check.bucket });
  }
  const failed = checks.filter(({ bucket }) => bucket !== "pass" && bucket !== "pending");
  if (failed.length > 0) return { reason: "checks-failed", next: guide("verify", "draft のまま失敗・取消・スキップの原因を調べる。成果物に原因があれば既存 PR の修正手順へ。環境が原因なら人に示す。"), detail: `Unsuccessful checks: ${failed.map(({ name, bucket }) => `${name} (${bucket})`).join(", ")}` };
  if (checks.some(({ bucket }) => bucket === "pending")) return { reason: "checks-pending", next: guide("ready", "CI 完了を待ってから ready を呼び直す。"), detail: "Checks are still pending." };
  return result.status === 0 ? checks : unreadable;
};

export const ready = ({ worktree }: WorktreeCall): Result => {
  const stop = stopped.bind(null, "ready");
  const facts = publishFactsOf(worktree);
  if ("reason" in facts) return stop(facts);
  const { last, prepared: { launch: { issue, repository } } } = facts;
  const moved = git(["rev-parse", "HEAD"], worktree) !== facts.head;
  if (last === null || facts.head !== last.commit || moved) {
    return stop({ reason: "not-published", next: moved ? guide("ask", "確認中に HEAD が変わった。公開せず人に示す。") : reviewBody, detail: `HEAD of ${worktree} has no publication record. Call publish.` });
  }
  const readPull = () => recordedPullOf(worktree, facts, last, "ready");
  const found = readPull();
  if ("reason" in found) return stop(found);
  const { number, commit } = last;
  const fields = { action: "ready", ok: true, number, url: found.pull.html_url, commit };
  if (found.pull.draft === false) return { ...fields, switched: false, checks: [] };

  const target = [String(number), "--repo", repository];
  const view = runQuiet("gh", ["pr", "view", ...target, "--json", "closingIssuesReferences"], worktree);
  const refs = view.status === 0 ? parseObject(view.stdout)?.closingIssuesReferences : null;
  if (!Array.isArray(refs)) return stop({ reason: "pulls-unreadable", next: retryRead, detail: `gh could not read closing issues: ${outputOf(view)}` });
  const ref = objectOf(refs[0]);
  const repo = objectOf(ref?.repository);
  const [owner, name] = repository.split("/");
  if (refs.length !== 1 || ref?.number !== issue || objectOf(repo?.owner)?.login !== owner || repo?.name !== name) {
    return stop({ reason: "closes-mismatch", detail: `${last.url} must close only ${repository}#${issue}.` });
  }
  const checks = checksOf(worktree, target);
  if ("reason" in checks) return stop(checks);
  const before = readPull();
  if ("reason" in before) return stop(before);
  if (!before.pull.draft) return stop({ reason: "pr-mismatch", detail: `${last.url} became ready during verification.` });
  const switched = runQuiet("gh", ["pr", "ready", ...target], worktree);
  if (switched.status !== 0) return stop({ reason: "ready-failed", next: guide("verify", "gh pr view で状態を確認し、まだ draft なら ready を呼び直す。"), detail: `gh pr ready failed: ${outputOf(switched)}` });
  const after = readPull();
  if ("reason" in after) return stop(after);
  if (after.pull.draft !== false) return stop({ reason: "ready-failed", next: guide("verify", "gh pr view で状態を確認し、まだ draft なら ready を呼び直す。"), detail: `${last.url} is still a draft after gh pr ready.` });
  return { ...fields, switched: true, checks };
};

const publishableAt = (
  worktree: string,
  facts: PublishFacts,
): { fields: Record<string, unknown>; pull?: Record<string, unknown> } | Problem => {
  const { launch } = facts.prepared;
  if (facts.last === null) return branchPullProblem(worktree, launch.repository, launch.branch) ?? { fields: {} };
  if (facts.head === facts.last.commit) {
    const detail = `HEAD of ${worktree} is the commit ${facts.last.commit} that ${facts.last.url} already has, and it holds the reviewed tree. There is nothing to push.`;
    return { reason: "already-published", next: guide("verify", "再送せず、公開後の確認と CI の結果を確認してから ready。"), detail };
  }
  const found = recordedPullOf(worktree, facts, facts.last, "publish");
  if ("reason" in found) return found;
  return { fields: { number: found.pull.number, url: found.pull.html_url }, pull: found.pull };
};

export const publishable = ({ worktree }: WorktreeCall): Result => {
  const stop = stopped.bind(null, "publishable");

  const facts = publishFactsOf(worktree);
  if ("reason" in facts) return stop(facts);
  const pull = publishableAt(worktree, facts);
  if ("reason" in pull) return stop(pull);
  return {
    action: "publishable",
    ok: true,
    ...publishFields(facts),
    ...pull.fields,
    launch_file: facts.prepared.launchPath,
  };
};

const ASSET_PREFIX = "https://github.com/user-attachments/assets/";
const ASSET_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ASSET_ID_LENGTH = 36;

const referenceOf = (path: string): string => `![${path}](${path})`;

const isVideo = (path: string): boolean => /\.(mp4|webm)$/i.test(path);

const assetAt = (text: string, at: number): boolean =>
  text.startsWith(ASSET_PREFIX, at) && ASSET_ID.test(text.slice(at + ASSET_PREFIX.length, at + ASSET_PREFIX.length + ASSET_ID_LENGTH));

const attachedLengthAt = (text: string, at: number, path: string): number | null => {
  const assetLength = ASSET_PREFIX.length + ASSET_ID_LENGTH;
  if (isVideo(path)) return assetAt(text, at) ? assetLength : null;
  const opening = `![${path}](`;
  if (!text.startsWith(opening, at) || !assetAt(text, at + opening.length)) return null;
  return text.startsWith(")", at + opening.length + assetLength) ? opening.length + assetLength + 1 : null;
};

const nextReferenceOf = (text: string, from: number, media: string[]): { at: number; path: string } | null =>
  media
    .map((path) => ({ at: text.indexOf(referenceOf(path), from), path }))
    .filter(({ at }) => at !== -1)
    .reduce<{ at: number; path: string } | null>((first, found) => (first === null || found.at < first.at ? found : first), null);

const unattachedOf = (built: string, actual: string, media: string[]): string[] | null => {
  const unattached: string[] = [];
  let builtAt = 0;
  let actualAt = 0;
  for (let found = nextReferenceOf(built, 0, media); found !== null; found = nextReferenceOf(built, builtAt, media)) {
    const literal = built.slice(builtAt, found.at);
    if (!actual.startsWith(literal, actualAt)) return null;
    actualAt += literal.length;
    const reference = referenceOf(found.path);
    const attached = attachedLengthAt(actual, actualAt, found.path);
    if (attached !== null) actualAt += attached;
    else if (actual.startsWith(reference, actualAt)) {
      actualAt += reference.length;
      if (!unattached.includes(found.path)) unattached.push(found.path);
    } else return null;
    builtAt = found.at + reference.length;
  }
  return actual.slice(actualAt) === built.slice(builtAt) ? unattached : null;
};

type BuiltBody = { text: string; media: string[]; attachments?: Map<string, Buffer> };

const publishedPullOf = (
  worktree: string,
  facts: PublishFacts,
  sent?: BuiltBody,
): { pull: Record<string, unknown>; body: string } | Problem => {
  const found = selectedPullOf(worktree, facts);
  if ("reason" in found) return found;
  const { pull } = found;
  const { last, head } = facts;
  if (last !== null && head !== last.commit && headShaOf(pull) === last.commit) {
    const detail = `The pull request ${pull.html_url} still has the published commit ${last.commit} as its head. Reviewed commit: ${head}.`;
    return { reason: "not-pushed", next: guide("verify", "gh pr view で先端を再確認。今回の commit なら published、前回のままなら body から確認。他は人に示す。"), detail };
  }
  const built = sent ?? bodyTextOf(worktree, facts);
  if ("reason" in built) return built;
  const unattached = typeof pull.body === "string" ? unattachedOf(built.text, pull.body, built.media) : null;
  const differing = [...differingOf(pull, facts, facts.head), ...(unattached === null ? ["body"] : [])];
  if (differing.length > 0) {
    const detail = `The pull request ${pull.html_url} differs from what launch.ts confirmed before the push: ${differing.join(", ")}. Show the differences to a human. Do not overwrite or repost.`;
    return { reason: "pr-mismatch", detail };
  }
  if (unattached !== null && unattached.length > 0) {
    if (built.attachments) return { reason: "media-unattached", next: guide("ask", "添付が不足している。再送せず PR とレビューした媒体を人に示す。"), detail: `The body of ${pull.html_url} still holds the relative reference of ${unattached.join(", ")}. Confirm the PR and reviewed media with a human before retrying.` };
    const bodyFile = join(facts.prepared.gate.dir, BODY_FILE);
    const detail = `The body of ${pull.html_url} still holds the relative reference of ${unattached.join(", ")}. In ${worktree}, run gh pr edit ${pull.number} --body-file ${bodyFile} with one --attach for every media of the body (${built.media.join(", ")}), then call published again.`;
    return { reason: "media-unattached", next: guide("verify", "旧記録の PR・本文・媒体を照合する。公開の合意があれば確認した本文と各媒体を gh pr edit --body-file と --attach で添付し、published。"), detail };
  }
  return { pull, body: pull.body as string };
};

export const published = ({ worktree }: WorktreeCall): Result => {
  const stop = stopped.bind(null, "published");

  const facts = publishFactsOf(worktree);
  if ("reason" in facts) return stop(facts);
  const found = publishedPullOf(worktree, facts);
  if ("reason" in found) return stop(found);
  return recordPublication("published", facts, found.pull, found.body);
};

const recordPublication = (action: "publish" | "published", facts: PublishFacts, pull: Record<string, unknown>, publicBody: string) => {
  const { launchPath, stored } = facts.prepared;
  const record = {
    number: pull.number,
    url: pull.html_url,
    commit: facts.head,
    tree: facts.tree,
    base_branch: facts.prepared.launch.base_branch,
    actor: facts.actor,
    body_digest: sha256Of(publicBody),
    at: new Date().toISOString(),
  };
  writeLaunch(launchPath, { ...stored, publications: [...listOf(stored, "publications"), record] });
  return {
    action,
    ok: true,
    ...publishFields(facts),
    number: record.number,
    url: record.url,
    body_digest: record.body_digest,
    at: record.at,
    launch_file: launchPath,
  };
};

const PUBLISHED_INSTEAD = "If this launch opened the pull request, call launch.ts published.";
const PUBLISHED_AFTER_CONFIRMATION = "Use launch.ts published to record a confirmed match.";
const PR_NUMBER = /^[1-9]\d*$/;

const withSentence = (problem: Problem, sentence: string): Problem => ({ ...problem, detail: `${problem.detail} ${sentence}` });

const verifyDelivery = guide("verify", "git ls-remote と gh pr view で先端・本文・添付を照合する。分岐・添付不足・成否不明なら再送せず人に示す。今回の PR が完成済みなら published、未反映と確認できた場合だけ body から確認する。");

const commandFailure = (reason: string, command: string, run: SpawnSyncReturns<string>): Problem => ({
  reason,
  next: reason === "remote-unreadable" ? retryRead : verifyDelivery,
  detail: `${command} exited ${run.status ?? run.signal}: ${stderrOf(run)}`,
});

const pushedPullOf = (worktree: string, facts: PublishFacts, built: BuiltBody): { pull: Record<string, unknown> } | Problem => {
  const found = selectedPullOf(worktree, facts);
  if ("reason" in found) return found;
  const { pull } = found;
  const differing = differingOf(pull, facts, facts.head);
  if (differing.length > 0) return recordedMismatchOf(pull, differing);
  if (typeof pull.body !== "string") return bodyChangedOf(pull);
  const recorded = facts.last?.bodyDigest;
  if (isDigest(recorded) && sha256Of(pull.body) === recorded) return { pull };
  return unattachedOf(built.text, pull.body, built.media) === null ? bodyChangedOf(pull) : { pull };
};

const remoteHeadOf = (worktree: string, remote: string, branch: string): { sha: string | null } | Problem => {
  const ref = `refs/heads/${branch}`;
  const listed = runQuiet("git", ["ls-remote", remote, ref], worktree);
  if (listed.status !== 0) return commandFailure("remote-unreadable", `git ls-remote ${remote} ${ref}`, listed);
  const line = listed.stdout.split("\n").find((entry) => entry.endsWith(`\t${ref}`));
  return { sha: line === undefined ? null : line.slice(0, line.indexOf("\t")) };
};

const pushCommit = (worktree: string, remote: string, commit: string, branch: string): Problem | null => {
  const pushed = runQuiet("git", ["push", "--no-follow-tags", remote, `${commit}:refs/heads/${branch}`], worktree);
  return pushed.status === 0 ? null : commandFailure("push-failed", `git push of ${commit} to refs/heads/${branch} of ${remote}`, pushed);
};

const createdNumberOf = (stdout: string): number | null => {
  const last = stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "").at(-1) ?? "";
  const number = last.slice(last.lastIndexOf("/") + 1);
  return last.includes("/") && PR_NUMBER.test(number) ? Number(number) : null;
};

const sendBody = (worktree: string, args: string[], text: string): SpawnSyncReturns<string> =>
  spawnSync("gh", [...args, "--body-file", "-"], { cwd: worktree, input: text, encoding: "utf8" });

const editPull = (worktree: string, number: unknown, facts: PublishFacts, { text, media, attachments }: BuiltBody): Problem | null => {
  const args = ["pr", "edit", String(number), "--repo", facts.prepared.launch.repository];
  const dir = media.length ? mkdtempSync(join(tmpdir(), "launch-media-")) : null;
  try {
    for (const path of media) {
      const file = join(dir!, path);
      mkdirSync(dirname(file), { recursive: true });
      args.push("--attach", path);
      if (attachments) {
        writeFileSync(file, attachments.get(path)!, { flag: "wx" });
        continue;
      }
      const fd = openSync(file, "wx");
      try {
        const blob = spawnSync("git", ["cat-file", "blob", `${facts.head}:${path}`], { cwd: worktree, stdio: ["ignore", fd, "pipe"], encoding: "utf8" });
        if (blob.status !== 0) return commandFailure("pr-edit-failed", `git cat-file of ${path}`, blob);
      } finally {
        closeSync(fd);
      }
    }
    const edited = sendBody(dir ?? worktree, args, text);
    return edited.status === 0 ? null : commandFailure("pr-edit-failed", "gh pr edit", edited);
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
};

interface Sharing {
  title: string;
  built: BuiltBody;
  pull: Record<string, unknown> | null;
  pushed: boolean;
}

const sharePull = (worktree: string, facts: PublishFacts, { title, built, pull, pushed }: Sharing): { created: boolean; attached: boolean } | Problem => {
  const { repository, branch } = facts.prepared.launch;
  const { text, media } = built;
  if (pull === null) {
    const args = ["pr", "create", "--draft", "--repo", repository, "--base", facts.prepared.launch.base_branch, "--head", branch, "--title", title];
    const created = sendBody(worktree, args, text);
    if (created.status !== 0) return commandFailure("pr-create-failed", "gh pr create", created);
    const number = createdNumberOf(created.stdout);
    if (number === null) {
      const detail = `gh pr create printed no pull request URL that ends in a positive integer: ${oneLine(created.stdout).slice(0, STDERR_LIMIT)}`;
      return { reason: "pr-create-failed", next: verifyDelivery, detail };
    }
    if (media.length === 0) return { created: true, attached: false };
    const failure = editPull(worktree, number, facts, built);
    if (failure) {
      const next = guide("verify", `gh pr view ${number} で作成済み PR の本文と添付を照合する。揃っていれば published。不足や不明点があれば再送せず人に示す。`);
      return { ...failure, next };
    }
    return { created: true, attached: true };
  }
  const settled = typeof pull.body === "string" && unattachedOf(text, pull.body, media)?.length === 0;
  if (!pushed && settled) return { created: false, attached: false };
  return editPull(worktree, pull.number, facts, built) ?? { created: false, attached: media.length > 0 };
};

export const publish = ({ worktree, bodyDigest }: WorktreeCall): Result => {
  const stop = stopped.bind(null, "publish");

  const facts = publishFactsOf(worktree);
  if ("reason" in facts) return stop(facts);
  const commit = facts.head;
  const built = bodyTextOf(worktree, facts);
  if ("reason" in built) return stop(built);
  if (sha256Of(built.text) !== bodyDigest) {
    return stop({ reason: "body-changed", next: reviewBody, detail: "The generated body changed. Run launch.ts body again, review the full text, and pass its body_digest with --body-digest." });
  }
  const ready = publishableAt(worktree, facts);
  if ("reason" in ready && ready.reason !== "already-pushed") {
    return stop(ready.reason === "branch-pr-exists" ? withSentence(ready, PUBLISHED_INSTEAD) : ready);
  }
  const { launch } = facts.prepared;
  const agreed = agreedIssueOf(launch, worktree);
  if (!("found" in agreed)) return stop(agreed);
  const existing = "reason" in ready ? pushedPullOf(worktree, facts, built) : { pull: ready.pull ?? null };
  if ("reason" in existing) return stop(existing);

  const remoteHead = remoteHeadOf(worktree, REMOTE, launch.branch);
  if ("reason" in remoteHead) return stop(remoteHead);
  const pushed = remoteHead.sha !== commit;
  const pushFailure = pushed ? pushCommit(worktree, REMOTE, commit, launch.branch) : null;
  if (pushFailure !== null) return stop(pushFailure);
  const title = `${agreed.found.title} (#${launch.issue})`;
  const shared = sharePull(worktree, facts, { title, built, pull: existing.pull, pushed });
  if ("reason" in shared) return stop(shared);

  const confirmed = publishedPullOf(worktree, facts, built);
  if ("reason" in confirmed) return stop(withSentence(confirmed, PUBLISHED_AFTER_CONFIRMATION));
  const result = recordPublication("publish", facts, confirmed.pull, confirmed.body);
  return { ...result, pushed, created: shared.created, attached: shared.attached };
};

const BODY_FILE = "pr-body.md";
const OMITTED = "(internal path omitted)";
const PATH_SUFFIX = /[A-Za-z0-9_./\\:@%+~=-]*/.source;
const HOME_OR_DRIVE = new RegExp(`(?<![\\w/:])(?:file:///|~/|[A-Za-z]:\\\\)${PATH_SUFFIX}`, "g");

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const rootPattern = (root: string, before = ""): RegExp => new RegExp(`${before}${escapeRegExp(root)}(?![\\w.-])${PATH_SUFFIX}`, "g");

const publicTextOf = (roots: string[]) => {
  const home = homedir().replace(/\/+$/, "");
  const patterns = [...roots.map((root) => rootPattern(root)), ...(home === "" ? [] : [rootPattern(home, "(?<![\\w/])")])];
  return (value: string): string => patterns.reduce((text, pattern) => text.replace(pattern, OMITTED), value).replace(HOME_OR_DRIVE, OMITTED);
};

const repoRootOf = (worktree: string): string[] => {
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], worktree);
  return common === null ? [] : [dirname(common)];
};

interface BodyDocument {
  path: string;
  role: string;
  reason: string;
}

interface BodyFields {
  assessments: Record<(typeof ASSESSED)[number], string>;
  documents: BodyDocument[];
  handoff: string[];
}

const bodyFieldsOf = (worktree: string, stored: Record<string, unknown>): BodyFields | Problem => {
  const independent = objectOf(currentReviewOf(stored)?.independent);
  const fields = independent === null ? null : publishedFieldsOf(independent, (path) => path !== "");
  if (fields !== null) return fields as BodyFields;
  const detail = `The last review round of ${worktree} has no assessments, documents, and handoff from the independent review. Call review to record them.`;
  return { reason: "no-assessments", next: guide("review", "review を直接呼び、新しい巡を記録する。"), detail };
};

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

const requiredLines = (stored: Record<string, unknown>, publicText: (value: string) => string): string[] => {
  const firsts = new Map<string, Record<string, unknown>>();
  const judgments = new Map<string, Record<string, unknown>>();
  for (const review of listOf(stored, "reviews")) {
    const record = objectOf(review) ?? {};
    for (const entry of listOf(record, "required")) {
      const finding = objectOf(entry);
      if (typeof finding?.key === "string" && !firsts.has(finding.key)) firsts.set(finding.key, finding);
    }
    const previous = listOf(objectOf(record.independent) ?? {}, "previous");
    for (let i = previous.length - 1; i >= 0; i--) {
      const judgment = objectOf(previous[i]);
      if (typeof judgment?.key === "string") judgments.set(judgment.key, judgment);
    }
    for (const entry of listOf(record, "rechecks")) {
      const recheck = objectOf(entry);
      if (typeof recheck?.key === "string" && (recheck.state === "fixed" || recheck.state === "open")) {
        judgments.set(recheck.key, { ...recheck, rechecked: true });
      }
    }
  }
  return [...firsts].map(([key, { side, problem, basis }]) => {
    const judgment = judgments.get(key);
    const state = judgment === undefined ? "unjudged" : String(judgment.state);
    const reason =
      judgment?.rechecked === true
        ? `${textOf(problem)} ${textOf(judgment.reason)}`
        : judgment !== undefined && nonEmpty(judgment.reason)
          ? judgment.reason
          : textOf(problem);
    return `- reported by ${String(side)} / ${typeof basis === "string" ? basis : "review"} / ${state}: ${publicText(reason)}`;
  });
};

const documentLink = (repository: string, commit: string, path: string): string =>
  `https://github.com/${repository}/blob/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`;

const mediaSection = (media: string[]): string[] =>
  media.length === 0 ? [] : ["## Media", ...media.flatMap((path) => [`\`${path}\``, referenceOf(path)])];

const mediaSteps = (media: string[]): string[] =>
  media.length === 0
    ? []
    : [
        `- Assigned AI: attach the media of the target commit (${media.join(", ")}) with \`gh pr edit --body-file\` and \`--attach\`, and confirm with \`launch.ts published\` that every media reference in the public body points at an uploaded file.`,
        "- Assigned AI: on the PR page, confirm that each media displays or plays and matches its path (rendered_media_check).",
      ];

const MEDIA_PATH = /^[A-Za-z0-9@._/-]+$/;

const MEDIA_DIR = "capture-media";

const committedMediaOf = (worktree: string, base: string, commit: string): string[] => {
  const diff = runQuiet("git", ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=AM", base, commit, "--", MEDIA_DIR], worktree);
  if (diff.status !== 0) return [];
  return diff.stdout.split("\0").filter((path) => path.startsWith(`${MEDIA_DIR}/`) && MEDIA_FILE.test(path));
};

const NUL_ESCAPE = "\\u0000";

const GITHUB_NUL = "\\^@";

const bodyTextOf = (worktree: string, facts: PublishFacts): BuiltBody | Problem => {
  const { stored, launch } = facts.prepared;
  const { issue, repository } = launch;
  const fields = bodyFieldsOf(worktree, stored);
  if ("reason" in fields) return fields;
  const reviewed = currentReviewOf(stored)?.capture;
  const capture = captureStateOf(facts.prepared, facts.tree);
  let attachments: Map<string, Buffer> | undefined;
  if (capture.decision === "reused" && capture.passed.n === reviewed) {
    attachments = capture.media.data;
  } else if (reviewed !== undefined || capture.decision !== "not_required") {
    return { reason: "not-captured", next: runNext, detail: "Capture and review the current script and tree before publishing." };
  }
  const legacy = objectOf(listOf(stored, "captures").at(-1))?.installed;
  const media = attachments ? [...attachments.keys()] : legacy === facts.tree ? committedMediaOf(worktree, launch.base, facts.head) : [];
  const unsupported = media.find((path) => !MEDIA_PATH.test(path));
  if (unsupported !== undefined) {
    const detail = `The media path ${JSON.stringify(unsupported)} has a character that launch.ts does not write into a pull request body.`;
    return { reason: "media-path-unsupported", detail };
  }
  const hidden = publicTextOf([worktree, ...repoRootOf(worktree)]);
  const publicText = (value: string): string => quoteReferences(hidden(value));
  const findingLines = requiredLines(stored, publicText);
  const { head: commit } = facts;
  const text = `${[
    `Closes #${issue}`,
    "## Changes and rationale",
    publicText(fields.assessments.code),
    "## Requirements coverage",
    publicText(fields.assessments.requirements),
    "## Verification and unverified items",
    `Target commit: ${commit}`,
    `launch.ts: the target commit holds the tree that the last review round accepted. Self review: accepted. Independent review: accepted.`,
    publicText(fields.assessments.tests),
    ...(findingLines.length > 0 ? ["## Findings and responses", ...findingLines] : []),
    "## Documents and sources",
    publicText(fields.assessments.documentation),
    ...fields.documents.map(
      ({ path, role, reason }) => `- [${path}](${documentLink(repository, commit, path)}) (${role}): ${publicText(reason)}`,
    ),
    ...mediaSection(media),
    "## Remaining work and owners",
    `When this body was written, the draft publication, CI, the ${media.length === 0 ? "body check" : "body and media checks"}, the switch to ready, and human approval were not complete.`,
    "- Assigned AI: publish this PR as a draft and confirm that every check reported on the same head succeeds, and that at least one check is reported.",
    ...(attachments ? ["- Assigned AI: confirm on the PR page that each attachment displays or plays and matches the reviewed capture (rendered_media_check)."] : mediaSteps(media)),
    ...fields.handoff.map((step) => `- ${publicText(step)}`),
    `- Assigned AI: compare the latest public body with the Issue, the target commit, the accepted review, and the verification results (published_body_check). After confirming ${media.length === 0 ? "the body and CI" : "the body, the media, and CI"} on the same head, recheck, switch to ready, and read it back (mark_ready). Keep the draft while anything is unconfirmed.`,
    "- Human: decide any change to requirements or permissions, and decide review, approval, and merge.",
  ].join("\n\n")}\n`;
  return { text: text.replaceAll(NUL_ESCAPE, GITHUB_NUL), media, attachments };
};

export const body = ({ worktree }: WorktreeCall): Result => {
  const stop = stopped.bind(null, "body");

  const facts = publishFactsOf(worktree);
  if ("reason" in facts) return stop(facts);
  const { gate, launchPath, launch } = facts.prepared;
  const built = bodyTextOf(worktree, facts);
  if ("reason" in built) return stop(built);
  const { text, media } = built;
  const bodyFile = join(gate.dir, BODY_FILE);
  writeFileSync(bodyFile, text, "utf8");
  return {
    action: "body",
    ok: true,
    issue: launch.issue,
    repository: launch.repository,
    branch: launch.branch,
    commit: facts.head,
    tree: facts.tree,
    body_file: bodyFile,
    body_digest: sha256Of(text),
    media,
    launch_file: launchPath,
  };
};
