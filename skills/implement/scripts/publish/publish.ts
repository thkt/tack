import { createTempDir, removeTempDir } from "../../../_lib/sweep-temp-dirs.ts";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { MEDIA_DIR } from "../capture/capture.ts";
import { join } from "node:path";
import {
  agreementKey,
  isPositiveSafeInteger,
  STDERR_LIMIT,
  stderrOf,
  type WorktreeCall,
  sha256,
  writeLaunch,
} from "../launch/state.ts";
import { agreedIssueOf } from "../launch/issue.ts";
import {
  oneLine,
  parseObject,
  objectOf,
  outputOf,
  REMOTE,
  runQuiet,
} from "../../../_lib/repository.ts";
import {
  type Problem,
  type Result,
  resumeWith,
  recoverWith,
  retryRead,
  stopped,
} from "../launch/recovery.ts";
import { type BuiltBody, matchBody } from "./media.ts";
import {
  type PublishFacts,
  publishFactsOf,
  publishFields,
  differingOf,
  pullUrl,
  headShaOf,
  selectedPullOf,
  type SelectedPull,
  publicationStart,
  alreadyPushed,
  updateAction,
  missingAttachments,
} from "./pulls.ts";
import { deliveryBody, expectedDelivery, rememberDelivery } from "./body.ts";

interface ConfirmedPull {
  number: number;
  url: string;
  body: string;
}

function publishedPullOf(
  facts: PublishFacts,
  found: SelectedPull | Problem,
  submitted?: BuiltBody,
): ConfirmedPull | Problem {
  const worktree = facts.prepared.gate.root;
  if ("reason" in found) return found;
  const { pull } = found;
  const { last, head } = facts;
  if (
    !found.differing.length &&
    last !== null &&
    head !== last.commit &&
    headShaOf(pull) === last.commit
  ) {
    return {
      reason: "not-pushed",
      next: verifyDelivery(worktree),
      detail: `The pull request ${pull.html_url} still has the published commit ${last.commit} as its head. Reviewed commit: ${head}.`,
    };
  }
  const built = submitted ?? expectedDelivery(facts);
  if ("reason" in built) return built;
  const matched = matchBody(built, pull.body);
  const differing = differingOf(found, facts, head);
  if (!matched) return mismatchProblem(pull.html_url, [...differing, "body"]);
  if (differing.length) return mismatchProblem(pull.html_url, differing);
  if (matched.missing.length)
    return missingAttachments(pull.html_url, matched.missing);
  return { number: pull.number, url: pull.html_url, body: matched.body };
}

function mismatchProblem(url: string, differing: string[]): Problem {
  return {
    reason: "pr-mismatch",
    detail: `The pull request ${url} differs from what launch.ts confirmed before the push: ${differing.join(", ")}.`,
  };
}

export const published = ({ worktree }: WorktreeCall): Result => {
  const facts = publishFactsOf(worktree, "recover");
  if ("reason" in facts) return stopped("published", facts);
  const found = selectedPullOf(facts.prepared, facts.last?.number);
  return confirmDelivery(facts, publishedPullOf(facts, found));
};

function closingIssueProblem(
  facts: PublishFacts,
  { number, url }: ConfirmedPull,
): Problem | null {
  const {
    launch: { issue, repository },
    gate,
  } = facts.prepared;
  const view = runQuiet(
    "gh",
    [
      "pr",
      "view",
      String(number),
      "--repo",
      repository,
      "--json",
      "closingIssuesReferences",
    ],
    gate.root,
  );
  const refs =
    view.status === 0
      ? parseObject(view.stdout)?.closingIssuesReferences
      : null;
  if (!Array.isArray(refs))
    return {
      reason: "pulls-unreadable",
      next: retryRead,
      detail: `gh could not read closing issues: ${outputOf(view)}`,
    };
  const ref = objectOf(refs[0]);
  const repo = objectOf(ref?.repository);
  const [owner, name] = repository.split("/");
  if (
    refs.length !== 1 ||
    ref?.number !== issue ||
    objectOf(repo?.owner)?.login !== owner ||
    repo?.name !== name
  ) {
    return {
      reason: "closes-mismatch",
      detail: `${url} must close only ${repository}#${issue}.`,
    };
  }
  return null;
}

function confirmDelivery(
  facts: PublishFacts,
  delivery: ConfirmedPull | Problem,
  sent?: { pushed: boolean; attached: boolean },
): Result {
  const worktree = facts.prepared.gate.root;
  const action = sent ? "publish" : "published";
  const fail = (problem: Problem) =>
    stopped(
      action,
      sent && problem.next?.action !== "ask"
        ? { ...problem, next: verifyDelivery(worktree) }
        : problem,
    );
  if ("reason" in delivery) return fail(delivery);
  const issue = closingIssueProblem(facts, delivery);
  if (issue) return fail(issue);
  const { number, url, body } = delivery;
  const { launchPath, stored } = facts.prepared;
  const record = {
    number,
    commit: facts.head,
    capture: facts.review.capture,
    agreement_key: agreementKey(facts.prepared),
    actor: facts.actor,
    body_digest: sha256(body),
  };
  const previous = objectOf(stored.publication);
  const duplicate =
    previous &&
    Object.entries(record).every(([key, value]) => previous[key] === value);
  const at = duplicate ? previous.at : new Date().toISOString();
  if (!duplicate)
    writeLaunch(launchPath, {
      ...stored,
      publication: { ...record, at },
    });
  return {
    action,
    ok: true,
    ...publishFields(facts),
    number,
    url,
    body_digest: record.body_digest,
    next: resumeWith(
      worktree,
      "publication-sent",
      "--verify",
      `${number}@${facts.head}`,
    ),
    at,
    launch_file: launchPath,
    ...(sent && {
      pushed: sent.pushed,
      created: !facts.last,
      attached: sent.attached,
    }),
  };
}

const verifyDelivery = (worktree: string) =>
  recoverWith(worktree, "published", "published-pr", "verify");

const commandFailure = (
  next: NonNullable<Problem["next"]>,
  reason: string,
  command: string,
  run: SpawnSyncReturns<string>,
): Problem => ({
  reason,
  next,
  detail: `${command} exited ${run.status ?? run.signal}: ${stderrOf(run)}`,
});

const remoteHeadOf = (
  worktree: string,
  branch: string,
): { sha: string | null } | Problem => {
  const ref = `refs/heads/${branch}`;
  const listed = runQuiet("git", ["ls-remote", REMOTE, ref], worktree);
  if (listed.status !== 0)
    return commandFailure(
      retryRead,
      "remote-unreadable",
      `git ls-remote ${REMOTE} ${ref}`,
      listed,
    );
  const line = listed.stdout
    .split("\n")
    .find((entry) => entry.endsWith(`\t${ref}`));
  return { sha: line === undefined ? null : line.slice(0, line.indexOf("\t")) };
};

const pushCommit = (
  worktree: string,
  commit: string,
  branch: string,
): Problem | null => {
  const pushed = runQuiet(
    "git",
    ["push", "--no-follow-tags", REMOTE, `${commit}:refs/heads/${branch}`],
    worktree,
  );
  return pushed.status === 0
    ? null
    : commandFailure(
        verifyDelivery(worktree),
        "push-failed",
        `git push of ${commit} to refs/heads/${branch} of ${REMOTE}`,
        pushed,
      );
};

const sendBody = (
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
  number: number,
  facts: PublishFacts,
  { text, media }: BuiltBody,
): Problem | null => {
  const args = [
    "pr",
    "edit",
    String(number),
    "--repo",
    facts.prepared.launch.repository,
  ];
  const send = (dir: string) => {
    const edited = sendBody(dir, args, text);
    return edited.status === 0
      ? null
      : commandFailure(
          { ...verifyDelivery(worktree), pull: number },
          "pr-edit-failed",
          "gh pr edit",
          edited,
        );
  };
  if (!media.length) return send(worktree);
  using scope = new DisposableStack();
  const dir = scope.adopt(createTempDir("launch-media-"), removeTempDir);
  mkdirSync(join(dir, MEDIA_DIR));
  for (const path of media) {
    const bytes = facts.shot?.attachments?.get(path);
    if (!bytes)
      return {
        reason: "not-captured",
        detail: `Missing reviewed file: ${path}`,
      };
    writeFileSync(join(dir, path), bytes, { flag: "wx" });
    args.push("--attach", path);
  }
  return send(dir);
};

const createPull = (
  facts: PublishFacts,
  title: string,
  built: BuiltBody,
): { number: number } | Problem => {
  const {
    launch: { repository, branch, base_branch: base },
    gate: { root: worktree },
  } = facts.prepared;
  rememberDelivery(facts.prepared, built);
  const args = [
    "pr",
    "create",
    "--repo",
    repository,
    "--base",
    base,
    "--head",
    branch,
    "--title",
    title,
  ];
  const created = sendBody(worktree, args, built.text);
  if (created.status !== 0)
    return commandFailure(
      verifyDelivery(worktree),
      "pr-create-failed",
      "gh pr create",
      created,
    );
  const url = created.stdout.trim().split("\n").at(-1)?.trim() ?? "";
  const number = Number(url.split("/").at(-1));
  if (!isPositiveSafeInteger(number) || url !== pullUrl(repository, number)) {
    return {
      reason: "pr-create-failed",
      next: verifyDelivery(worktree),
      detail: `Expected a PR URL for ${repository} with a positive safe integer from gh pr create: ${oneLine(created.stdout).slice(0, STDERR_LIMIT)}`,
    };
  }
  return { number };
};

function attachCreated(
  facts: PublishFacts,
  number: number,
  built: BuiltBody,
): Problem | null {
  const worktree = facts.prepared.gate.root;
  const live = selectedPullOf(facts.prepared, number);
  if ("reason" in live) return { ...live, next: verifyDelivery(worktree) };
  const differing = differingOf(live, facts, facts.head);
  if (live.pull.body !== built.text) differing.push("body");
  if (differing.length)
    return {
      ...mismatchProblem(live.pull.html_url, differing),
      next: verifyDelivery(worktree),
    };
  return editPull(worktree, number, facts, built);
}

export const publish = (
  { worktree }: WorktreeCall,
  submission: { id: string; input: string },
): Result => {
  const stop = stopped.bind(null, "publish");

  const facts = publishFactsOf(worktree, "publish");
  if ("reason" in facts) return stop(facts);
  const commit = facts.head;
  const built = deliveryBody(facts, submission);
  if ("reason" in built) return stop(built);
  const start = publicationStart(facts);
  if ("reason" in start) return stop(start);
  const { launch } = facts.prepared;
  const agreed = agreedIssueOf(launch, worktree);
  if (!("found" in agreed)) return stop(agreed);
  const remoteHead = remoteHeadOf(worktree, launch.branch);
  if ("reason" in remoteHead) return stop(remoteHead);
  const pushed = remoteHead.sha !== commit;
  if (start.kind === "pushed" && pushed)
    return stop(alreadyPushed(facts, start.found));
  if (pushed) {
    const failure = pushCommit(worktree, commit, launch.branch);
    if (failure) return stop(failure);
  }
  const attached = built.media.length > 0;
  const finish = (number: number) => {
    const live = selectedPullOf(facts.prepared, number);
    return confirmDelivery(facts, publishedPullOf(facts, live, built), {
      pushed,
      attached,
    });
  };
  if (!facts.last) {
    const title = `${agreed.found.title} (#${launch.issue})`;
    const created = createPull(facts, title, built);
    if ("reason" in created) return stop(created);
    const { number } = created;
    const failure = attached && attachCreated(facts, number, built);
    if (failure) return stop(failure);
    return finish(number);
  }
  const { number } = facts.last;
  const update = updateAction(start, facts, number, built);
  if ("reason" in update) return stop(update);
  rememberDelivery(facts.prepared, built);
  if (!("edit" in update))
    return confirmDelivery(facts, update, { pushed, attached: false });
  const failure = editPull(worktree, number, facts, built);
  if (failure) return stop(failure);
  return finish(number);
};
