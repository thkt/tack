import {
  parseArray,
  nonEmpty,
  objectOf,
  parseObject,
  outputOf,
  REMOTE,
  remoteProblem,
  runQuiet,
} from "../../../_lib/repository.ts";
import { nextOf, type Accepted, type PublicationPurpose } from "../workflow.ts";
import { reviewedAt } from "../review/decisions.ts";
import {
  notPrepared,
  isDigest,
  isPositiveSafeInteger,
  type Launch,
  type Prepared,
  type WorktreeCall,
  sha256,
} from "../launch/state.ts";
import {
  type Problem,
  type Result,
  guide,
  recoverWith,
  resumeWith,
  retryRead,
  stopped,
} from "../launch/recovery.ts";
import { repositoryTargetOf } from "../launch/issue.ts";
import { type BuiltBody, matchBody } from "./media.ts";

export interface ReviewedChange {
  prepared: Prepared;
  head: string;
  tree: string;
  review: Accepted["review"];
  shot: Accepted["shot"];
  agreement: Accepted["agreement"];
}
export const publicationDisabled = (): Problem => ({
  reason: "no-publish",
  detail: "Publication disabled for this worktree.",
  next: guide("report", "local-only"),
});

export const reviewedChangeOf = (
  worktree: string,
  purpose: PublicationPurpose,
): ReviewedChange | Problem => {
  const prepared = reviewedAt(worktree);
  if (prepared === null) return notPrepared(worktree);
  if (prepared.launch.no_publish) return publicationDisabled();
  const next = nextOf(worktree, prepared, purpose);
  if (next.kind === "stop") return next;
  if (next.kind === "call") {
    const detail = `run would call ${next.action} next for ${worktree}, so the current working tree has no accepted review against the agreed Issue.`;
    return { reason: "not-accepted", next: resumeWith(worktree), detail };
  }
  return publicationTarget(next);
};

export function publicationTarget(next: Accepted): ReviewedChange | Problem {
  const { prepared, state, review, shot, agreement } = next;
  if (!state.done) return { reason: "not-done", detail: state.detail };
  const { head, tree } = state;

  if (tree !== review.tree) {
    const detail = `Commit ${head} in ${prepared.gate.root} does not match the reviewed tree ${String(review.tree)}.`;
    return { reason: "commit-mismatch", detail };
  }
  return { prepared, head, tree, review, shot, agreement };
}

interface Publication {
  commit: string;
  number: number;
  url: string;
  actor: string;
  bodyDigest: unknown;
}

const lastPublicationOf = ({
  stored,
  launchPath,
  launch,
}: Prepared): Publication | null | Problem => {
  if (stored.publication === undefined) return null;
  const last = objectOf(stored.publication);
  if (
    last !== null &&
    nonEmpty(last.actor) &&
    nonEmpty(last.commit) &&
    isPositiveSafeInteger(last.number)
  ) {
    return {
      actor: last.actor,
      commit: last.commit,
      number: last.number,
      url: pullUrl(launch.repository, last.number),
      bodyDigest: last.body_digest,
    };
  }
  const detail = `The publication in ${launchPath} lacks an actor, a commit, or a positive safe integer number. launch.ts does not repair it.`;
  return { reason: "publications-unreadable", detail };
};

const actorOf = (worktree: string): string | Problem => {
  const user = runQuiet("gh", ["api", "user", "--jq", ".login"], worktree);
  if (user.status === 0 && nonEmpty(user.stdout)) return user.stdout.trim();
  return {
    reason: "no-actor",
    detail: "gh api user returned no login.",
  };
};

function sameBranch(
  pull: Record<string, unknown> | null,
  { repository, branch }: Launch,
) {
  const head = objectOf(pull?.head);
  return head?.ref === branch && objectOf(head.repo)?.full_name === repository;
}

function branchPullOf(
  worktree: string,
  launch: Launch,
): { pull: Record<string, unknown> } | null | Problem {
  const { repository, branch } = launch;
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
  const selected = pulls.filter((pull): pull is Record<string, unknown> =>
    sameBranch(objectOf(pull), launch),
  );
  if (selected.length > 1) {
    const detail = `${selected.length} open pull requests of ${repository} use the branch ${branch}: ${selected.map(urlOf).join(", ")}.`;
    return { reason: "several-prs", detail };
  }
  return selected.length ? { pull: selected[0] } : null;
}

const urlOf = (pull: Record<string, unknown>): string =>
  typeof pull.html_url === "string" ? pull.html_url : "unknown";

function branchConflict(
  worktree: string,
  branch: string,
  found: Record<string, unknown>,
): Problem {
  const next = recoverWith(worktree, "published", "created-pr", "verify");
  return {
    reason: "branch-pr-exists",
    next,
    detail: `An open pull request already uses the branch ${branch}: ${urlOf(found)}.`,
  };
}

export interface PublishFacts extends ReviewedChange {
  last: Publication | null;
  actor: string;
}

export function agreementConflict(prepared: Prepared): Problem | null {
  const last = lastPublicationOf(prepared);
  if (!last || "reason" in last) return last;
  const selected = selectedPullOf(prepared, last.number);
  if ("reason" in selected) return selected;
  const { pull, differing } = selected;
  if (
    !differing.length &&
    headShaOf(pull) === last.commit &&
    pull.draft === false
  )
    return null;
  return {
    reason: "pr-mismatch",
    detail: `Cannot confirm the recorded open PR at ${last.url} and ${last.commit}.`,
  };
}

export const publishFactsOf = (
  worktree: string,
  action: PublicationPurpose,
): PublishFacts | Problem => {
  const change = reviewedChangeOf(worktree, action);
  if ("reason" in change) return change;
  const last = lastPublicationOf(change.prepared);
  if (last && "reason" in last) return last;
  const { launch } = change.prepared;
  const remote = remoteProblem(worktree, launch.repository);
  if (remote !== null) return remote;
  const target = repositoryTargetOf(
    launch.repository,
    worktree,
    action === "publish" || action === "repair",
  );
  if ("reason" in target) return target;
  const actor = actorOf(worktree);
  if (typeof actor !== "string") return actor;
  return { ...change, last, actor };
};

export const publishFields = ({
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

type Pull = Record<string, unknown> & { number: number; html_url: string };
export type SelectedPull = { pull: Pull; differing: string[] };

const hasIdentity = (pull: Record<string, unknown>): pull is Pull =>
  isPositiveSafeInteger(pull.number) && nonEmpty(pull.html_url);

export const differingOf = (
  { pull, differing: identity }: SelectedPull,
  facts: PublishFacts,
  commit: string,
): string[] => {
  const differing = [];
  if (pull.draft !== false) differing.push("draft");
  if (
    objectOf(pull.user)?.login !== facts.actor ||
    (facts.last && facts.last.actor !== facts.actor)
  )
    differing.push("author");
  if (headShaOf(pull) !== commit) differing.push("head");
  const base = identity.indexOf("base");
  if (base >= 0) return identity.toSpliced(base, 0, ...differing);
  if (objectOf(pull.base)?.ref !== facts.prepared.launch.base_branch)
    differing.push("base");
  return [...identity, ...differing];
};

export const pullUrl = (repository: string, number: number) =>
  `https://github.com/${repository}/pull/${number}`;

export const headShaOf = (pull: Record<string, unknown>): unknown =>
  objectOf(pull.head)?.sha;

export const reviewBody = (worktree: string) =>
  resumeWith(worktree, "publication-request");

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

export function numberedPullOf(
  worktree: string,
  repository: string,
  number: number,
): SelectedPull | Problem {
  const result = runQuiet(
    "gh",
    ["api", `repos/${repository}/pulls/${number}`],
    worktree,
  );
  const pull = result.status === 0 ? parseObject(result.stdout) : null;
  if (!pull || !hasIdentity(pull))
    return {
      reason: "pulls-unreadable",
      next: retryRead,
      detail: `Cannot read ${pullUrl(repository, number)}.`,
    };
  return { pull, differing: pullDifferences(pull, repository, number) };
}

export function selectedPullOf(
  { gate: { root: worktree }, launch }: Prepared,
  number?: number,
): SelectedPull | Problem {
  const { repository, branch } = launch;
  if (number !== undefined) {
    const selected = numberedPullOf(worktree, repository, number);
    if ("reason" in selected) return selected;
    if (!sameBranch(selected.pull, launch))
      return {
        reason: "pr-mismatch",
        detail: `Expected ${repository}:${branch} as the head of ${selected.pull.html_url}.`,
      };
    return selected;
  }
  const found = branchPullOf(worktree, launch);
  if (!found)
    return {
      reason: "no-pr",
      next: reviewBody(worktree),
      detail: `No open pull request of ${repository} uses the branch ${branch}.`,
    };
  return "reason" in found ? found : identifyPull(found.pull, launch);
}

function identifyPull(
  pull: Record<string, unknown>,
  { repository, branch }: Launch,
): SelectedPull | Problem {
  if (!hasIdentity(pull))
    return {
      reason: "pulls-unreadable",
      next: retryRead,
      detail: `gh listed an open pull request for the branch ${branch} that lacks a positive safe integer number or a non-empty html_url.`,
    };
  return { pull, differing: pullDifferences(pull, repository, pull.number) };
}

export const missingAttachments = (
  url: string,
  missing: string[],
): Problem => ({
  reason: "media-unattached",
  next: guide("ask", "missing-attachments"),
  detail: `The body of ${url} still holds the relative reference of ${missing.join(", ")}.`,
});

export function recordedProblem(
  facts: PublishFacts,
  last: Publication,
  found: SelectedPull | Problem,
): Problem | null {
  if ("reason" in found) return found;
  const mismatch = attributeProblem(found, facts, last.commit);
  if (mismatch) return mismatch;
  if (!isDigest(last.bodyDigest))
    return {
      reason: "publications-unreadable",
      next: recoverWith(
        facts.prepared.gate.root,
        "published",
        "published-body",
      ),
      detail: `Missing or invalid body digest for ${last.url}. Cannot verify the published body.`,
    };
  const { body, html_url } = found.pull;
  return typeof body === "string" && sha256(body) === last.bodyDigest
    ? null
    : bodyChanged(html_url);
}

function bodyChanged(url: string): Problem {
  return {
    reason: "body-changed",
    detail: `The body of the pull request ${url} changed after launch.ts recorded it. launch.ts does not overwrite a change someone else made. A human decides how to keep it.`,
  };
}

function attributeProblem(
  found: SelectedPull,
  facts: PublishFacts,
  commit: string,
): Problem | null {
  const differing = differingOf(found, facts, commit);
  if (!differing.length) return null;
  return {
    reason: "pr-mismatch",
    detail: `The pull request ${found.pull.html_url} differs from the publication launch.json records: ${differing.join(", ")}.`,
  };
}

function checkUpdate(
  found: SelectedPull,
  facts: PublishFacts,
  built: BuiltBody,
) {
  const mismatch = attributeProblem(found, facts, facts.head);
  if (mismatch) return mismatch;
  const { body, html_url } = found.pull;
  const matched = matchBody(built, body);
  if (matched?.missing.length)
    return missingAttachments(html_url, matched.missing);
  if (matched)
    return { number: found.pull.number, url: html_url, body: matched.body };
  if (typeof body === "string" && sha256(body) === facts.last?.bodyDigest)
    return { edit: true };
  return bodyChanged(html_url);
}

type Start = { kind: "ready" } | { kind: "pushed"; found: SelectedPull };

export function updateAction(
  start: Start,
  facts: PublishFacts,
  number: number,
  built: BuiltBody,
) {
  if (start.kind === "pushed") {
    const initial = checkUpdate(start.found, facts, built);
    if (!("edit" in initial)) return initial;
  }
  const live = selectedPullOf(facts.prepared, number);
  return "reason" in live ? live : checkUpdate(live, facts, built);
}

export function publicationStart(facts: PublishFacts): Start | Problem {
  const {
    launch,
    gate: { root: worktree },
  } = facts.prepared;
  const { last, head } = facts;
  if (!last) {
    const found = branchPullOf(worktree, launch);
    if (!found) return { kind: "ready" };
    return "reason" in found
      ? found
      : branchConflict(worktree, launch.branch, found.pull);
  }
  if (head === last.commit)
    return {
      reason: "already-published",
      next: resumeWith(worktree, "published"),
      detail: `HEAD of ${worktree} is the commit ${last.commit} that ${last.url} already has, and it holds the reviewed tree. There is nothing to push.`,
    };
  const found = selectedPullOf(facts.prepared, last.number);
  if ("reason" in found) return found;
  if (!found.differing.length && headShaOf(found.pull) === head)
    return { kind: "pushed", found };
  return recordedProblem(facts, last, found) ?? { kind: "ready" };
}

export function alreadyPushed(
  facts: PublishFacts,
  found: SelectedPull,
): Problem {
  return {
    reason: "already-pushed",
    next: reviewBody(facts.prepared.gate.root),
    detail: `The pull request ${found.pull.html_url} already has the commit ${facts.head} as its head.`,
  };
}

export const publishable = ({ worktree }: WorktreeCall): Result => {
  const stop = stopped.bind(null, "publishable");

  const facts = publishFactsOf(worktree, "inspect");
  if ("reason" in facts) return stop(facts);
  const start = publicationStart(facts);
  if ("reason" in start) return stop(start);
  if (start.kind === "pushed") return stop(alreadyPushed(facts, start.found));
  const { last } = facts;
  return {
    action: "publishable",
    ok: true,
    ...publishFields(facts),
    ...(last && { number: last.number, url: last.url }),
    launch_file: facts.prepared.launchPath,
  };
};
