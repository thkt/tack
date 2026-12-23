/// <reference types="node" />
import { capturedParagraph } from "./prompts.ts";
import { effective, reviewHistory, agreementPeriod } from "./decisions.ts";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { git } from "../../_lib/gate_record.ts";
import {
  agreedIssueOf,
  invalidateWork,
  digestOf,
  openIssueOf,
  ASSESSED,
  isDigest,
  isPositiveSafeInteger,
  lastOf,
  listOf,
  nonEmpty,
  notPrepared,
  objectOf,
  oneLine,
  outputOf,
  parseObject,
  type Prepared,
  preparedAt,
  type Problem,
  publishTargetOf,
  REMOTE,
  remoteProblem,
  type Result,
  runQuiet,
  STDERR_LIMIT,
  stderrOf,
  guide,
  recoverWith,
  resumeWith,
  retryRead,
  stopped,
  type WorktreeCall,
  worktreeStateOf,
  sha256,
  writeLaunch,
} from "./launch-state.ts";
import { type BuiltBody, matchBody, mediaSection } from "./rendered-media.ts";
import { quoteReferences } from "./quote.ts";
import { PASSED_CHECK, passedCheckFor } from "./check.ts";
import { captureStateOf } from "./capture.ts";
import {
  currentReviewOf,
  nextOf,
  generatePublication,
  publishedUnaccepted,
} from "./turns.ts";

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

const lastPublicationOf = ({
  stored,
  launchPath,
  launch,
}: Prepared): Publication | null | Problem => {
  const { publications } = stored;
  if (!Array.isArray(publications) || publications.length === 0) return null;
  const last = objectOf(publications.at(-1));
  if (
    last !== null &&
    nonEmpty(last.commit) &&
    isPositiveSafeInteger(last.number) &&
    last.url === pullUrl(launch.repository, last.number)
  ) {
    return {
      commit: last.commit,
      number: last.number,
      url: last.url,
      bodyDigest: last.body_digest,
    };
  }
  const detail = `The last entry of publications in ${launchPath} lacks a commit, a positive safe integer number, or a url. launch.ts does not repair it.`;
  return { reason: "publications-unreadable", detail };
};

const actorOf = (worktree: string): string | Problem => {
  const user = runQuiet("gh", ["api", "user", "--jq", ".login"], worktree);
  if (user.status === 0 && nonEmpty(user.stdout)) return user.stdout.trim();
  return {
    reason: "no-actor",
    detail: "gh api user returned no login. Fix the gh authentication.",
  };
};

const branchPullsOf = (
  worktree: string,
  repository: string,
  branch: string,
): Record<string, unknown>[] | Problem => {
  const owner = repository.slice(0, repository.indexOf("/"));
  const args = [
    "api",
    `repos/${repository}/pulls`,
    "--method",
    "GET",
    "-f",
    "state=open",
    "-f",
    `head=${owner}:${branch}`,
  ];
  const listed = runQuiet("gh", args, worktree);
  const pulls = listed.status === 0 ? parseArray(listed.stdout) : null;
  if (pulls === null) {
    const detail = `gh could not list the open pull requests of ${repository} for the branch ${branch}: ${outputOf(listed)}`;
    return { reason: "pulls-unreadable", next: retryRead, detail };
  }
  return pulls.map(objectOf).filter((pull): pull is Record<string, unknown> => {
    const head = objectOf(pull?.head);
    return (
      head?.ref === branch && objectOf(head?.repo)?.full_name === repository
    );
  });
};

const urlOf = (pull: Record<string, unknown>): string =>
  typeof pull.html_url === "string" ? pull.html_url : "unknown";

const branchPullProblem = (
  worktree: string,
  repository: string,
  branch: string,
): Problem | null => {
  const pulls = branchPullsOf(worktree, repository, branch);
  if (!Array.isArray(pulls)) return pulls;
  const [found] = pulls;
  if (found === undefined) return null;
  const next = recoverWith(
    worktree,
    "published",
    "今回作成した PR と確認できた場合だけ記録する。別の PR や作成者不明なら人に示す。",
    "verify",
  );
  return {
    reason: "branch-pr-exists",
    next,
    detail: `An open pull request already uses the branch ${branch}: ${urlOf(found)}.`,
  };
};

interface PublishFacts {
  prepared: Prepared;
  tree: string;
  head: string;
  last: Publication | null;
  actor: string;
}

export const agree = (
  { worktree, restrictions }: WorktreeCall,
  expected?: string,
  verification?: unknown,
  confirmed?: Exclude<ReturnType<typeof openIssueOf>, Problem>,
): Result => {
  const stop = stopped.bind(null, "agree");

  const prepared = preparedAt(worktree);
  if (prepared === null) return stop(notPrepared(worktree));
  const { launchPath, stored, launch } = prepared;
  const opened =
    confirmed ?? openIssueOf(launch.issue, launch.repository, worktree);
  if ("reason" in opened) return stop(opened);
  const { found } = opened;
  const digest = digestOf(found);
  if (expected && digest !== expected)
    return stop({
      reason: "requirements-changed",
      detail: "Issue changed during agreement.",
    });
  const changed = digest !== launch.issue_digest;
  const previous = objectOf(stored.verification);
  const moved = previous && previous.base !== launch.base;
  const after = listOf(stored, "reviews").length;
  const boundaries = listOf(stored, "agreement_changes");
  const updated = {
    ...stored,
    ...restrictions,
    issue_digest: digest,
    ...(verification && (changed || moved)
      ? invalidateWork(stored, moved ? "base" : "agreement", verification)
      : {}),
    ...(changed && after
      ? {
          agreement_changes: [
            ...boundaries,
            {
              after,
              issue_digest: digest,
              rereads: listOf(stored, "rereads").length,
            },
          ],
        }
      : {}),
  };
  if (!updated.no_publish) {
    const last = lastPublicationOf(prepared);
    if (last && "reason" in last) return stop(last);
    if (last) {
      const selected = selectedPullOf(worktree, { prepared, last });
      if ("reason" in selected) return stop(selected);
      const pr = selected.pull;
      if (
        selected.differing.length ||
        headShaOf(pr) !== last.commit ||
        typeof pr.draft !== "boolean"
      ) {
        return stop({
          reason: "pr-mismatch",
          detail: `Cannot confirm the recorded open PR at ${last.url} and ${last.commit}.`,
        });
      }
      if (!pr.draft)
        return stop({
          reason: "pr-ready",
          detail: last.url,
          next: guide(
            "ask",
            "再公開する場合は人の確認後にこの PR を draft に戻し、start からやり直す。",
          ),
        });
    }
  }
  if (changed || moved || Object.keys(restrictions ?? {}).length)
    writeLaunch(launchPath, updated);
  return {
    action: "agree",
    ok: true,
    issue: launch.issue,
    issue_digest: digest,
    changed,
    title: found.title,
    body: found.body,
  };
};

const publishFactsOf = (
  worktree: string,
  inspect = false,
): PublishFacts | Problem => {
  const prepared = preparedAt(worktree);
  if (prepared === null) return notPrepared(worktree);
  const { stored, launch } = prepared;
  if (launch.no_publish)
    return {
      reason: "no-publish",
      detail: "Publication disabled for this worktree.",
      next: guide("report", "手元の結果と未確認事項を返して終える。"),
    };
  const next = nextOf(worktree, prepared, false, inspect);
  if (next.kind === "stop") return next;
  if (next.kind === "call") {
    const detail = `run would call ${next.action} next for ${worktree}, so the current working tree has no accepted review against the agreed Issue. Resume the worktree first.`;
    return { reason: "not-accepted", next: resumeWith(worktree), detail };
  }
  const state = worktreeStateOf(worktree, stored, launch);
  if (!state.done) return { reason: "not-done", detail: state.detail };
  const { head, tree } = state;
  const last = lastPublicationOf(prepared);
  if (last !== null && "reason" in last) return last;
  const reviewed = currentReviewOf(stored)?.tree;
  if (tree !== reviewed) {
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

const publishFields = ({
  prepared: { launch },
  tree,
  actor,
  head: commit,
}: PublishFacts) => ({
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

type SelectedPull = { pull: Record<string, unknown>; differing: string[] };

const differingOf = (
  { pull, differing: identity }: SelectedPull,
  facts: PublishFacts,
  commit: string,
  requireDraft = true,
): string[] => {
  const differing = identity.filter((field) => field !== "base");
  if (requireDraft && pull.draft !== true) differing.push("draft");
  if (objectOf(pull.user)?.login !== facts.actor) differing.push("author");
  if (headShaOf(pull) !== commit) differing.push("head");
  if (
    identity.includes("base") ||
    objectOf(pull.base)?.ref !== facts.prepared.launch.base_branch
  )
    differing.push("base");
  return differing;
};

const pullUrl = (repository: string, number: number) =>
  `https://github.com/${repository}/pull/${number}`;

const headShaOf = (pull: Record<string, unknown>): unknown =>
  objectOf(pull.head)?.sha;

const reviewBody = (worktree: string) =>
  resumeWith(
    worktree,
    "公開依頼なら再開して本文を全文確認し、新しい next.args を使う。",
  );

export const pullDifferences = (
  pull: Record<string, unknown>,
  repository: string,
  number: number,
): string[] => {
  const differing = [];
  if (pull.number !== number) differing.push("number");
  if (pull.html_url !== pullUrl(repository, number)) differing.push("url");
  if (pull.state !== "open") differing.push("state");
  if (objectOf(objectOf(pull.base)?.repo)?.full_name !== repository)
    differing.push("base");
  return differing;
};

const selectedPullOf = (
  worktree: string,
  facts: Pick<PublishFacts, "prepared" | "last">,
  expected = facts.last?.number,
): SelectedPull | Problem => {
  const { repository, branch } = facts.prepared.launch;
  const selected = branchPullsOf(worktree, repository, branch);
  if (!Array.isArray(selected)) return selected;
  if (selected.length === 0) {
    const recorded =
      facts.last === null ? "" : ` Recorded pull request: ${facts.last.url}.`;
    return {
      reason: "no-pr",
      next: facts.last
        ? guide("ask", "記録の PR URL を示し、再作成しない。")
        : reviewBody(worktree),
      detail: `No open pull request of ${repository} uses the branch ${branch}.${recorded}`,
    };
  }
  if (selected.length > 1) {
    const detail = `${selected.length} open pull requests of ${repository} use the branch ${branch}: ${selected.map(urlOf).join(", ")}.`;
    return { reason: "several-prs", detail };
  }
  const [pull] = selected;
  if (!isPositiveSafeInteger(pull.number) || !nonEmpty(pull.html_url)) {
    const detail = `gh listed an open pull request for the branch ${branch} that lacks a positive safe integer number or a non-empty html_url.`;
    return { reason: "pulls-unreadable", next: retryRead, detail };
  }
  return {
    pull,
    differing: pullDifferences(pull, repository, expected ?? pull.number),
  };
};

type PullCheck =
  | { action: "publish" | "ready"; last: Publication }
  | { action: "pushed"; built: BuiltBody };

const recordedPullOf = (
  worktree: string,
  facts: PublishFacts,
  check: PullCheck,
  found = selectedPullOf(worktree, facts),
): { pull: Record<string, unknown> } | Problem => {
  if ("reason" in found) return found;
  const { pull } = found;
  if (
    !found.differing.length &&
    check.action === "publish" &&
    headShaOf(pull) === facts.head
  ) {
    return {
      reason: "already-pushed",
      next: reviewBody(worktree),
      detail: `The pull request ${urlOf(pull)} already has the commit ${facts.head} as its head.`,
    };
  }
  if (check.action === "ready" && typeof pull.draft !== "boolean") {
    return {
      reason: "pulls-unreadable",
      next: retryRead,
      detail: `Cannot determine whether ${check.last.url} is a draft.`,
    };
  }
  const commit = check.action === "pushed" ? facts.head : check.last.commit;
  const differing = differingOf(found, facts, commit, check.action !== "ready");
  if (differing.length > 0) {
    const detail = `The pull request ${urlOf(pull)} differs from the publication launch.json records: ${differing.join(", ")}.`;
    return { reason: "pr-mismatch", detail };
  }
  const digest = facts.last?.bodyDigest;
  if (check.action !== "pushed" && !isDigest(digest)) {
    return {
      reason: "publications-unreadable",
      next: recoverWith(
        worktree,
        "published",
        "上書きしない。HEAD が公開済みで本文 digest だけが欠け、人が再照合を選んだ場合だけ記録する。",
      ),
      detail: `Missing or invalid body digest for ${check.last.url}. Cannot verify the published body.`,
    };
  }
  if (typeof pull.body === "string" && sha256(pull.body) === digest)
    return found;
  if (check.action === "pushed" && matchBody(check.built, pull.body))
    return found;
  const detail = `The body of the pull request ${urlOf(pull)} changed after launch.ts recorded it. launch.ts does not overwrite a change someone else made. A human decides how to keep it.`;
  return { reason: "body-changed", detail };
};

const noChecks = (): Problem => ({
  reason: "no-checks",
  next: guide("report", "検査報告がないことを伝え、draft のまま終える。"),
  detail: "No checks have been reported for this pull request.",
});

export const checksOf = (
  worktree: string,
  result: Pick<
    SpawnSyncReturns<string>,
    "stdout" | "stderr" | "error" | "status"
  >,
): { name: string; bucket: string }[] | Problem => {
  const rows = parseArray(result.stdout);
  const unreadable = {
    reason: "pulls-unreadable",
    next: retryRead,
    detail: `gh could not read pull request checks: ${outputOf(result)}`,
  };
  if (rows === null) return unreadable;
  if (rows.length === 0) return noChecks();
  const checks = [];
  for (const row of rows) {
    const check = objectOf(row);
    if (typeof check?.name !== "string" || typeof check.bucket !== "string")
      return unreadable;
    if (
      !["pass", "fail", "pending", "cancel", "skipping"].includes(check.bucket)
    )
      return unreadable;
    checks.push({ name: check.name, bucket: check.bucket });
  }
  const failed = checks.filter(
    ({ bucket }) => bucket !== "pass" && bucket !== "pending",
  );
  if (failed.length > 0)
    return {
      reason: "checks-failed",
      next: guide(
        "verify",
        "draft のまま失敗・取消・スキップの原因を調べる。成果物に原因があれば既存 PR の修正手順へ。環境が原因なら人に示す。",
      ),
      detail: `Unsuccessful checks: ${failed.map(({ name, bucket }) => `${name} (${bucket})`).join(", ")}`,
    };
  if (checks.some(({ bucket }) => bucket === "pending"))
    return {
      reason: "checks-pending",
      next: resumeWith(
        worktree,
        "CI 完了を待ってから同じ worktree で再開する。",
      ),
      detail: "Checks are still pending.",
    };
  return result.status === 0 ? checks : unreadable;
};

export const ready = async (
  { worktree, mediaChecked }: WorktreeCall,
  verifyOnly = false,
): Promise<Result> => {
  const stop = stopped.bind(null, "ready");
  const facts = publishFactsOf(worktree, verifyOnly);
  if ("reason" in facts) return stop(facts);
  const {
    last,
    prepared: {
      launch: { issue, repository },
    },
  } = facts;
  const moved = () => git(["rev-parse", "HEAD"], worktree) !== facts.head;
  const notPublished = (next: Problem["next"]) =>
    stop({
      reason: "not-published",
      next,
      detail: `HEAD of ${worktree} has no publication record.`,
    });
  const changedHead = guide(
    "ask",
    "確認中に HEAD が変わった。公開せず人に示す。",
  );
  if (moved()) return notPublished(changedHead);
  if (last === null || facts.head !== last.commit)
    return notPublished(reviewBody(worktree));
  const readPull = () =>
    recordedPullOf(worktree, facts, { action: "ready", last });
  const found = readPull();
  if ("reason" in found) return stop(found);
  const { number, commit } = last;
  const fields = {
    action: "ready",
    ok: true,
    number,
    url: found.pull.html_url,
    commit,
  };
  if (found.pull.draft === false)
    return {
      ...fields,
      switched: false,
      checks: [],
      next: guide(
        "report",
        "既に ready。添付の表示・再生、閉じる Issue、CI は今回未確認と伝える。",
      ),
    };

  const target = [String(number), "--repo", repository];
  const view = runQuiet(
    "gh",
    ["pr", "view", ...target, "--json", "closingIssuesReferences"],
    worktree,
  );
  const refs =
    view.status === 0
      ? parseObject(view.stdout)?.closingIssuesReferences
      : null;
  if (!Array.isArray(refs))
    return stop({
      reason: "pulls-unreadable",
      next: retryRead,
      detail: `gh could not read closing issues: ${outputOf(view)}`,
    });
  const ref = objectOf(refs[0]);
  const repo = objectOf(ref?.repository);
  const [owner, name] = repository.split("/");
  if (
    refs.length !== 1 ||
    ref?.number !== issue ||
    objectOf(repo?.owner)?.login !== owner ||
    repo?.name !== name
  ) {
    return stop({
      reason: "closes-mismatch",
      detail: `${last.url} must close only ${repository}#${issue}.`,
    });
  }
  const result = runQuiet(
    "gh",
    ["pr", "checks", ...target, "--json", "name,state,bucket"],
    worktree,
  );
  if (!result.error && result.status === 1 && result.stdout === "") {
    const fallback = runQuiet(
      "gh",
      ["pr", "view", ...target, "--json", "statusCheckRollup"],
      worktree,
    );
    const rollup =
      fallback.status === 0 && !fallback.error
        ? parseObject(fallback.stdout)?.statusCheckRollup
        : null;
    if (Array.isArray(rollup) && rollup.length === 0) return stop(noChecks());
  }
  const checks = checksOf(worktree, result);
  if ("reason" in checks) return stop(checks);
  const body = String(found.pull.body);
  const url = pullUrl(repository, number);
  const built = bodyTextOf(worktree, facts);
  if ("reason" in built) return stop(built);
  const matched = matchBody(built, body);
  if (verifyOnly && !matched)
    return stop({
      reason: "body-changed",
      detail: "Published body differs from the current review.",
    });
  if (built.attachments.size && matched?.missing.length !== 0) {
    return stop({
      reason: "media-mismatch",
      detail:
        "The published body does not include the reviewed media. Leave the PR in draft.",
    });
  }
  const files = lastOf(facts.prepared.stored, "captures")?.files;
  const confirmation = sha256(
    JSON.stringify([url, commit, last.bodyDigest, files]),
  );
  if (mediaChecked !== undefined && mediaChecked !== confirmation) {
    return stop({
      reason: "media-confirmation-mismatch",
      next: resumeWith(
        worktree,
        "確認値を使い回さず、--media-checked なしで同じ worktree で再開する。",
      ),
      detail: "The media confirmation does not match this publication.",
    });
  }
  if (mediaChecked === undefined && matched?.verifyMedia) {
    try {
      const mismatch = await matched.verifyMedia(url);
      if (mismatch)
        return stop({
          reason: "media-mismatch",
          detail: `The attachment differs from the reviewed capture: ${mismatch}`,
        });
    } catch (error) {
      return stopped(
        "ready",
        {
          reason: "media-unverified",
          detail: String(error),
          next: guide(
            "verify",
            "draft のままログイン済みの PR 画面で commit と全媒体の表示・再生をレビュー済みの内容に照らす。一致した場合だけ next.args で再開する。不明・不一致なら人に示す。",
          ),
        },
        { url, commit, confirmation },
      );
    }
  }
  const before = readPull();
  if ("reason" in before) return stop(before);
  if (!before.pull.draft)
    return stop({
      reason: "pr-mismatch",
      detail: `${last.url} became ready during verification.`,
    });
  if (moved()) return notPublished(changedHead);
  if (verifyOnly) return { ...fields, action: "verify", checks };
  const switched = runQuiet("gh", ["pr", "ready", ...target], worktree);
  const verifySwitch = guide(
    "verify",
    "gh pr view で状態を確認し、まだ draft なら同じ worktree で再開する。",
    ["resume", worktree],
  );
  if (switched.status !== 0)
    return stop({
      reason: "ready-failed",
      next: verifySwitch,
      detail: `gh pr ready failed: ${outputOf(switched)}`,
    });
  const selected = selectedPullOf(worktree, facts);
  if ("reason" in selected) return stop({ ...selected, next: verifySwitch });
  const after = recordedPullOf(
    worktree,
    facts,
    { action: "ready", last },
    selected,
  );
  if ("reason" in after || moved()) {
    const problem =
      "reason" in after
        ? after
        : {
            reason: "not-published",
            detail: "Local HEAD changed during ready.",
          };
    if (
      selected.differing.length ||
      selected.pull.draft !== false ||
      objectOf(selected.pull.user)?.login !== facts.actor
    )
      return stop({ ...problem, next: verifySwitch });
    const undo = runQuiet("gh", ["pr", "ready", ...target, "--undo"], worktree);
    const restored = selectedPullOf(worktree, facts);
    if (
      "reason" in restored ||
      restored.differing.length ||
      restored.pull.draft !== true
    )
      return stop({
        reason: "ready-failed",
        detail:
          problem.detail +
          " Could not confirm return to draft. " +
          outputOf(undo),
        next: guide(
          "ask",
          last.url + " の状態を確認し、未検証の変更をマージしない。",
        ),
      });
    return stop({
      ...problem,
      detail: problem.detail + " Restored draft status.",
      next: verifySwitch,
    });
  }
  if (after.pull.draft !== false)
    return stop({
      reason: "ready-failed",
      next: verifySwitch,
      detail: `${last.url} is still a draft after gh pr ready.`,
    });
  return {
    ...fields,
    switched: true,
    checks,
    next: guide("report", "PR の URL と手元の報告を返す。マージは人が決める。"),
  };
};

const publishableAt = (
  worktree: string,
  facts: PublishFacts,
): { pull: Record<string, unknown> | null } | Problem => {
  const { launch } = facts.prepared;
  if (facts.last === null)
    return (
      branchPullProblem(worktree, launch.repository, launch.branch) ?? {
        pull: null,
      }
    );
  if (facts.head === facts.last.commit) {
    const detail = `HEAD of ${worktree} is the commit ${facts.last.commit} that ${facts.last.url} already has, and it holds the reviewed tree. There is nothing to push.`;
    return {
      reason: "already-published",
      next: resumeWith(
        worktree,
        "再送せず、同じ worktree で公開後の確認に進む。",
      ),
      detail,
    };
  }
  return recordedPullOf(worktree, facts, {
    action: "publish",
    last: facts.last,
  });
};

export const publishable = ({ worktree }: WorktreeCall): Result => {
  const stop = stopped.bind(null, "publishable");

  const facts = publishFactsOf(worktree, true);
  if ("reason" in facts) return stop(facts);
  const found = publishableAt(worktree, facts);
  if ("reason" in found) return stop(found);
  const { pull } = found;
  return {
    action: "publishable",
    ok: true,
    ...publishFields(facts),
    ...(pull && { number: pull.number, url: pull.html_url }),
    launch_file: facts.prepared.launchPath,
  };
};

const publishedPullOf = (
  worktree: string,
  facts: PublishFacts,
  sent?:
    | { phase: "attach"; built: BuiltBody; created: number }
    | { phase: "record"; built: BuiltBody; created?: number },
): { pull: Record<string, unknown>; body: string } | Problem => {
  const found = selectedPullOf(worktree, facts, sent?.created);
  if ("reason" in found) return found;
  const { pull } = found;
  const { last, head } = facts;
  if (
    !found.differing.length &&
    last !== null &&
    head !== last.commit &&
    headShaOf(pull) === last.commit
  ) {
    const detail = `The pull request ${urlOf(pull)} still has the published commit ${last.commit} as its head. Reviewed commit: ${head}.`;
    return {
      reason: "not-pushed",
      next: recoverWith(
        worktree,
        "published",
        "PR の先端が今回の commit に進んだ場合だけ記録する。前回のままなら start から本文を再確認し、他は人に示す。",
        "verify",
      ),
      detail,
    };
  }
  const built = sent?.built ?? bodyTextOf(worktree, facts);
  if ("reason" in built) return built;
  const unattached = matchBody(built, pull.body)?.missing ?? null;
  const differing = differingOf(found, facts, head);
  if (
    unattached === null ||
    (sent?.phase === "attach" && pull.body !== built.text)
  )
    differing.push("body");
  if (differing.length > 0) {
    const detail = `The pull request ${urlOf(pull)} differs from what launch.ts confirmed before the push: ${differing.join(", ")}. Show the differences to a human. Do not overwrite or repost.`;
    return { reason: "pr-mismatch", detail };
  }
  if (sent?.phase !== "attach" && unattached?.length) {
    return {
      reason: "media-unattached",
      next: guide(
        "ask",
        "添付が不足している。再送せず PR とレビューした媒体を人に示す。",
      ),
      detail: `The body of ${urlOf(pull)} still holds the relative reference of ${unattached.join(", ")}. Confirm the PR and reviewed media with a human before retrying.`,
    };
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

const recordPublication = (
  action: "publish" | "published",
  facts: PublishFacts,
  pull: Record<string, unknown>,
  publicBody: string,
) => {
  const { launchPath, stored } = facts.prepared;
  const record = {
    number: pull.number,
    url: pull.html_url,
    commit: facts.head,
    tree: facts.tree,
    base_branch: facts.prepared.launch.base_branch,
    actor: facts.actor,
    body_digest: sha256(publicBody),
    at: new Date().toISOString(),
  };
  writeLaunch(launchPath, {
    ...stored,
    publications: [...listOf(stored, "publications"), record],
  });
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

const verifyDelivery = (worktree: string) =>
  recoverWith(
    worktree,
    "published",
    "git ls-remote と gh pr view で先端・本文・添付を照合し、今回の PR が完成済みの場合だけ記録する。未反映と確認できれば start から再確認。分岐・添付不足・成否不明なら再送せず人に示す。",
    "verify",
  );

const commandFailure = (
  worktree: string,
  reason: string,
  command: string,
  run: SpawnSyncReturns<string>,
): Problem => ({
  reason,
  next: reason === "remote-unreadable" ? retryRead : verifyDelivery(worktree),
  detail: `${command} exited ${run.status ?? run.signal}: ${stderrOf(run)}`,
});

export const remoteHeadOf = (
  worktree: string,
  remote: string,
  branch: string,
): { sha: string | null } | Problem => {
  const ref = `refs/heads/${branch}`;
  const listed = runQuiet("git", ["ls-remote", remote, ref], worktree);
  if (listed.status !== 0)
    return commandFailure(
      worktree,
      "remote-unreadable",
      `git ls-remote ${remote} ${ref}`,
      listed,
    );
  const line = listed.stdout
    .split("\n")
    .find((entry) => entry.endsWith(`\t${ref}`));
  return { sha: line === undefined ? null : line.slice(0, line.indexOf("\t")) };
};

export const pushCommit = (
  worktree: string,
  remote: string,
  commit: string,
  branch: string,
): Problem | null => {
  const pushed = runQuiet(
    "git",
    ["push", "--no-follow-tags", remote, `${commit}:refs/heads/${branch}`],
    worktree,
  );
  return pushed.status === 0
    ? null
    : commandFailure(
        worktree,
        "push-failed",
        `git push of ${commit} to refs/heads/${branch} of ${remote}`,
        pushed,
      );
};

export const sendBody = (
  worktree: string,
  args: string[],
  text: string,
): SpawnSyncReturns<string> =>
  spawnSync("gh", [...args, "--body-file", "-"], {
    cwd: worktree,
    input: text,
    encoding: "utf8",
  });

const editPull = (
  worktree: string,
  number: unknown,
  facts: PublishFacts,
  { text, attachments }: BuiltBody,
): Problem | null => {
  const args = [
    "pr",
    "edit",
    String(number),
    "--repo",
    facts.prepared.launch.repository,
  ];
  const dir = attachments.size ? createTempDir("launch-media-") : null;
  try {
    for (const [path, bytes] of attachments) {
      const file = join(dir!, path);
      mkdirSync(dirname(file), { recursive: true });
      args.push("--attach", path);
      writeFileSync(file, bytes, { flag: "wx" });
    }
    const edited = sendBody(dir ?? worktree, args, text);
    return edited.status === 0
      ? null
      : commandFailure(worktree, "pr-edit-failed", "gh pr edit", edited);
  } finally {
    if (dir) removeTempDir(dir);
  }
};

interface Sharing {
  title: string;
  built: BuiltBody;
  pull: Record<string, unknown> | null;
  pushed: boolean;
}

export const createDraft = (
  worktree: string,
  repository: string,
  base: string,
  branch: string,
  title: string,
  text: string,
): { number: number } | Problem => {
  const args = [
    "pr",
    "create",
    "--draft",
    "--repo",
    repository,
    "--base",
    base,
    "--head",
    branch,
    "--title",
    title,
  ];
  const created = sendBody(worktree, args, text);
  if (created.status !== 0)
    return commandFailure(
      worktree,
      "pr-create-failed",
      "gh pr create",
      created,
    );
  const url = created.stdout.trim().split("\n").at(-1)?.trim() ?? "";
  const number = Number(url.split("/").at(-1));
  if (!isPositiveSafeInteger(number) || url !== pullUrl(repository, number)) {
    const detail = `Expected a PR URL for ${repository} with a positive safe integer from gh pr create: ${oneLine(created.stdout).slice(0, STDERR_LIMIT)}`;
    return {
      reason: "pr-create-failed",
      next: verifyDelivery(worktree),
      detail,
    };
  }
  return { number };
};

const sharePull = (
  worktree: string,
  facts: PublishFacts,
  { title, built, pull, pushed }: Sharing,
): { created?: number; attached: boolean } | Problem => {
  const { repository, branch } = facts.prepared.launch;
  const { text, attachments } = built;
  if (pull === null) {
    const result = createDraft(
      worktree,
      repository,
      facts.prepared.launch.base_branch,
      branch,
      title,
      text,
    );
    if ("reason" in result) return result;
    const { number } = result;
    if (attachments.size === 0) return { created: number, attached: false };
    const live = publishedPullOf(worktree, facts, {
      built,
      phase: "attach",
      created: number,
    });
    if ("reason" in live) return { ...live, next: verifyDelivery(worktree) };
    const failure = editPull(worktree, number, facts, built);
    if (failure) {
      const next = recoverWith(
        worktree,
        "published",
        `PR #${number} の本文と添付を照合し、揃っている場合だけ記録する。不足や不明点があれば再送せず人に示す。`,
        "verify",
      );
      return { ...failure, next };
    }
    return { created: number, attached: true };
  }
  const settled = matchBody(built, pull.body)?.missing.length === 0;
  if (!pushed && settled) return { attached: false };
  return (
    editPull(worktree, pull.number, facts, built) ?? {
      attached: attachments.size > 0,
    }
  );
};

export const publish = ({ worktree, bodyDigest }: WorktreeCall): Result => {
  const stop = stopped.bind(null, "publish");

  const facts = publishFactsOf(worktree);
  if ("reason" in facts) return stop(facts);
  const commit = facts.head;
  const built = bodyTextOf(worktree, facts);
  if ("reason" in built) return stop(built);
  if (sha256(built.text) !== bodyDigest) {
    return stop({
      reason: "body-changed",
      next: reviewBody(worktree),
      detail:
        "The generated body changed. Use launch.ts resume <worktree> and review the new body before publishing.",
    });
  }
  const ready = publishableAt(worktree, facts);
  if ("reason" in ready && ready.reason !== "already-pushed") {
    return stop(ready);
  }
  const { launch } = facts.prepared;
  const agreed = agreedIssueOf(launch, worktree);
  if (!("found" in agreed)) return stop(agreed);
  const existing =
    "reason" in ready
      ? recordedPullOf(worktree, facts, { action: "pushed", built })
      : ready;
  if ("reason" in existing) return stop(existing);

  const remoteHead = remoteHeadOf(worktree, REMOTE, launch.branch);
  if ("reason" in remoteHead) return stop(remoteHead);
  const pushed = remoteHead.sha !== commit;
  const pushFailure = pushed
    ? pushCommit(worktree, REMOTE, commit, launch.branch)
    : null;
  if (pushFailure !== null) return stop(pushFailure);
  const title = `${agreed.found.title} (#${launch.issue})`;
  const shared = sharePull(worktree, facts, {
    title,
    built,
    pull: existing.pull,
    pushed,
  });
  if ("reason" in shared) return stop(shared);

  const confirmed = publishedPullOf(worktree, facts, {
    built,
    phase: "record",
    created: shared.created,
  });
  if ("reason" in confirmed)
    return stop({
      ...confirmed,
      next:
        confirmed.next?.action === "ask"
          ? confirmed.next
          : verifyDelivery(worktree),
    });
  const result = recordPublication(
    "publish",
    facts,
    confirmed.pull,
    confirmed.body,
  );
  return {
    ...result,
    pushed,
    created: shared.created !== undefined,
    attached: shared.attached,
  };
};

const OMITTED = "(internal path omitted)";
const PATH_SUFFIX = /[A-Za-z0-9_./\\:@%+~=-]*/.source;
const HOME_OR_DRIVE = new RegExp(
  `(?<![\\w/:])(?:file:///|~/|[A-Za-z]:\\\\)${PATH_SUFFIX}`,
  "g",
);

const rootPattern = (root: string, before = ""): RegExp =>
  new RegExp(`${before}${RegExp.escape(root)}(?![\\w.-])${PATH_SUFFIX}`, "g");

const publicTextOf = (roots: string[]) => {
  const home = homedir().replace(/\/+$/, "");
  const patterns = [
    ...roots.map((root) => rootPattern(root)),
    ...(home === "" ? [] : [rootPattern(home, "(?<![\\w/])")]),
  ];
  return (value: string): string =>
    patterns
      .reduce((text, pattern) => text.replace(pattern, OMITTED), value)
      .replace(HOME_OR_DRIVE, OMITTED);
};

const repoRootOf = (worktree: string): string[] => {
  const common = git(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    worktree,
  );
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

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

const requiredLines = (
  stored: Record<string, unknown>,
  publicText: (value: string) => string,
): string[] => {
  const firsts = new Map<string, Record<string, unknown>>();
  const judgments = new Map<string, Record<string, unknown>>();
  for (const review of agreementPeriod(
    reviewHistory(stored),
    stored.issue_digest,
  )) {
    const record = objectOf(review) ?? {};
    const { required, waived } = effective(record);
    for (const key of waived.keys()) firsts.delete(String(key));
    for (const entry of required) {
      const finding = objectOf(entry);
      if (typeof finding?.key === "string")
        firsts.getOrInsert(finding.key, finding);
    }
    const previous = listOf(objectOf(record.independent) ?? {}, "previous");
    for (let i = previous.length - 1; i >= 0; i--) {
      const judgment = objectOf(previous[i]);
      if (typeof judgment?.key === "string")
        judgments.set(judgment.key, judgment);
    }
    for (const entry of listOf(record, "rechecks")) {
      const recheck = objectOf(entry);
      if (
        typeof recheck?.key === "string" &&
        (recheck.state === "fixed" || recheck.state === "open")
      ) {
        judgments.set(recheck.key, { ...recheck, rechecked: true });
      }
    }
  }
  return Array.from(firsts, ([key, { side, problem, basis }]) => {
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

const documentLink = (
  repository: string,
  commit: string,
  path: string,
): string =>
  `https://github.com/${repository}/blob/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`;

const MEDIA_PATH = /^[A-Za-z0-9@._/-]+$/;

const NUL_ESCAPE = "\\u0000";

const GITHUB_NUL = "\\^@";

const publicationInput = (worktree: string, facts: PublishFacts) => {
  const { stored, launch } = facts.prepared;
  const review = currentReviewOf(stored);
  const capture = captureStateOf(facts.prepared, facts.tree);
  const captured = capture.decision === "reused" ? capture.passed.n : undefined;
  if (capture.decision === "execute" || captured !== review?.capture) {
    return {
      reason: "not-captured",
      next: resumeWith(worktree),
      detail:
        "Capture and review the current script and tree before publishing.",
    };
  }
  const attachments =
    capture.decision === "reused"
      ? capture.media.data
      : new Map<string, Buffer>();
  const media = [...attachments.keys()];
  const unsupported = media.find((path) => !MEDIA_PATH.test(path));
  if (unsupported !== undefined) {
    const detail = `The media path ${JSON.stringify(unsupported)} has a character that launch.ts does not write into a pull request body.`;
    return { reason: "media-path-unsupported", detail };
  }
  const hidden = publicTextOf([worktree, ...repoRootOf(worktree)]);
  const publicText = (value: string): string => quoteReferences(hidden(value));
  const findingLines = requiredLines(stored, publicText);
  const passed =
    review?.review_check === "passed" &&
    passedCheckFor(lastOf(stored, "checks"), facts.tree);
  const evidence = {
    tree: facts.tree,
    check: passed ? PASSED_CHECK : "unconfirmed",
    self: objectOf(review?.self)?.verified,
    independent: objectOf(review?.independent)?.verified,
    required: findingLines,
  };
  const key = sha256(
    JSON.stringify([
      launch.base,
      launch.issue_digest,
      stored.agreement_generation,
      evidence,
      capture.decision === "reused" ? capture.passed.files : null,
      captured,
    ]),
  );
  const capturedText =
    capture.decision === "reused"
      ? capturedParagraph(
          capture.media.output,
          capture.media.names,
          join(facts.prepared.gate.dir, "capture.ts"),
        )
      : undefined;
  return {
    key,
    evidence,
    capturedText,
    passed,
    publicText,
    findingLines,
    media,
    attachments,
  };
};

const missingBody = (
  worktree: string,
  detail = "No validated publication for the accepted change.",
): Problem => ({
  reason: "no-assessments",
  next: resumeWith(worktree, "生成結果を確認し、本文生成から再開する。"),
  detail,
});

const publicationFields = (
  facts: PublishFacts,
  key: string,
): BodyFields | null => {
  const { stored } = facts.prepared;
  const saved = objectOf(stored.publication_body);
  const output =
    saved?.key === key
      ? objectOf(saved.fields)
      : stored.publication_body === undefined
        ? objectOf(currentReviewOf(stored)?.independent)
        : null;
  if (
    !output ||
    publishedUnaccepted(output, facts.prepared.gate.root, facts.tree)
  )
    return null;
  return output as unknown as BodyFields;
};

const bodyTextOf = (
  worktree: string,
  facts: PublishFacts,
  input = publicationInput(worktree, facts),
): BuiltBody | Problem => {
  if (input.reason !== undefined) return input;
  const { passed, publicText, findingLines, media, attachments } = input;
  const { issue, repository } = facts.prepared.launch;
  const fields = publicationFields(facts, input.key);
  if (!fields) return missingBody(worktree);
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
    ...(passed ? [PASSED_CHECK] : []),
    publicText(fields.assessments.tests),
    ...(findingLines.length > 0
      ? ["## Findings and responses", ...findingLines]
      : []),
    "## Documents and sources",
    publicText(fields.assessments.documentation),
    ...fields.documents.map(
      ({ path, role, reason }) =>
        `- [${path}](${documentLink(repository, commit, path)}) (${role}): ${publicText(reason)}`,
    ),
    ...mediaSection(media),
    "## Remaining work and owners",
    ...fields.handoff.map((step) => `- ${publicText(step)}`),
    `- launch.ts: verify the published commit, body, ${media.length ? "media, " : ""}closing Issue and CI before marking the draft ready.`,
    "- Human: decide any change to requirements or permissions, and decide review, approval, and merge.",
  ].join("\n\n")}\n`;
  return { text: text.replaceAll(NUL_ESCAPE, GITHUB_NUL), attachments };
};

export const body = async (
  call: WorktreeCall,
  inspect = true,
  generate = true,
): Promise<Result> => {
  const { worktree } = call;
  const stop = stopped.bind(null, "body");

  let facts = publishFactsOf(worktree, inspect);
  if ("reason" in facts) return stop(facts);
  const input = publicationInput(worktree, facts);
  if (input.reason !== undefined) return stop(input);
  let built = bodyTextOf(worktree, facts, input);
  if ("reason" in built && generate) {
    const result = await generatePublication(
      call,
      input.evidence,
      input.capturedText,
    );
    if ("reason" in result) return stop(result);
    if (!result.output)
      return stop(
        missingBody(worktree, result.error ?? "Missing publication fields."),
      );
    const invalid = publishedUnaccepted(
      result.output,
      worktree,
      input.evidence.tree,
    );
    if (invalid) return stop(missingBody(worktree, invalid));
    const current = publishFactsOf(worktree, inspect);
    if ("reason" in current) return stop(current);
    const after = publicationInput(worktree, current);
    if (after.reason !== undefined) return stop(after);
    if (after.key !== input.key || current.head !== facts.head)
      return stop(
        missingBody(worktree, "Publication inputs changed during generation."),
      );
    const { launchPath, stored } = current.prepared;
    const { assessments, documents, handoff } = result.output;
    const publication_body = {
      key: input.key,
      fields: { assessments, documents, handoff },
    };
    current.prepared.stored = { ...stored, publication_body };
    writeLaunch(launchPath, current.prepared.stored);
    facts = current;
    built = bodyTextOf(worktree, facts, after);
  }
  if ("reason" in built) return stop(built);
  const { launchPath, launch } = facts.prepared;
  const { text, attachments } = built;
  return {
    action: "body",
    ok: true,
    issue: launch.issue,
    repository: launch.repository,
    branch: launch.branch,
    commit: facts.head,
    tree: facts.tree,
    body: text,
    body_digest: sha256(text),
    media: [...attachments.keys()],
    launch_file: launchPath,
  };
};
