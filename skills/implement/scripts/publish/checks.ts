import { publicationDisabled } from "./pulls.ts";
import {
  parseArray,
  nonEmpty,
  objectOf,
  outputOf,
  parseObject,
  runQuiet,
} from "../../../_lib/repository.ts";
import { type SpawnSyncReturns } from "node:child_process";
import { git } from "../../../_lib/gate.ts";
import {
  agreementKey,
  isPositiveSafeInteger,
  lastOf,
  preparedAt,
  notPrepared,
  type WorktreeCall,
} from "../launch/state.ts";
import { uncommittedOf } from "../launch/commit.ts";
import {
  mismatch,
  type Problem,
  type Result,
  guide,
  resumeWith,
  retryRead,
  stopped,
} from "../launch/recovery.ts";

import { reviewBody, numberedPullOf, headShaOf, pullUrl } from "./pulls.ts";

const noChecks = (): Problem => ({
  reason: "no-checks",
  next: guide("report", "missing-check-report"),
  detail: "No checks have been reported for this pull request.",
});

export const checksOf = (
  result: Pick<
    SpawnSyncReturns<string>,
    "stdout" | "stderr" | "error" | "status"
  >,
):
  | { name: string; bucket: string }[]
  | (Problem & { failures?: { name: string; link?: string }[] }) => {
  const unreadable = (): Problem => ({
    reason: "pulls-unreadable",
    next: retryRead,
    detail: `gh could not read pull request checks: ${outputOf(result)}`,
  });
  const checks = parseArray(result.stdout)?.map((row) => {
    const { name, bucket, link } = objectOf(row) ?? {};
    if (
      typeof name !== "string" ||
      typeof bucket !== "string" ||
      !["pass", "fail", "pending", "cancel", "skipping"].includes(bucket)
    )
      return null;
    return { name, bucket, ...(nonEmpty(link) && { link }) };
  });
  if (!checks?.every((check) => check !== null)) return unreadable();
  if (!checks.length) return noChecks();
  const failed = checks.filter(
    ({ bucket }) => bucket !== "pass" && bucket !== "pending",
  );
  if (failed.length > 0)
    return {
      reason: "checks-failed",
      failures: failed
        .filter(({ bucket }) => bucket === "fail")
        .map(({ name, link }) => ({ name, link })),
      next: guide("verify", "ci-failure"),
      detail: `Unsuccessful checks: ${failed.map(({ name, bucket }) => `${name} (${bucket})`).join(", ")}`,
    };
  if (checks.some(({ bucket }) => bucket === "pending"))
    return {
      reason: "checks-pending",
      detail: "Checks are still pending.",
    };
  return result.status === 0 ? checks : unreadable();
};

const listenForCI = (url: string) => [
  "gh",
  "event",
  "listen",
  "--resource",
  url,
  "--event",
  "com.github.pull_request.check_suite.status.changed.v1",
  "--event",
  "com.github.pull_request.head.changed.v1",
  "--event",
  "com.github.pull_request.state.changed.v1",
  "--follow",
  "--timeout",
  "30m",
];

export const verifyPublication = (
  { worktree }: WorktreeCall,
  key?: string,
  prepared = preparedAt(worktree),
): Result => {
  const stop = stopped.bind(null, "verify");
  if (!prepared) return stop(notPrepared(worktree));
  const { stored, launch } = prepared;
  if (launch.no_publish) return stop(publicationDisabled());
  const { repository } = launch;
  const last = objectOf(stored.publication);
  if (!last || !isPositiveSafeInteger(last.number) || !nonEmpty(last.commit))
    return stop({
      reason: "not-published",
      next: reviewBody(worktree),
      detail: "No recorded PR commit.",
    });
  const { number, commit } = last;
  const url = pullUrl(repository, number);
  const ref = `${number}@${commit}`;
  if (key !== undefined && key !== ref) return mismatch();
  if (!key) {
    if (last.agreement_key !== agreementKey(prepared))
      return stop({
        reason: "not-published",
        next: reviewBody(worktree),
        detail: "The agreement changed after publication.",
      });
    const capture = launch.capture_required
      ? lastOf(stored, "captures")?.n
      : undefined;
    if (last.capture !== capture)
      return stop({
        reason: "media-mismatch",
        detail: "The capture changed after publication.",
      });
  }
  const readHead = (): Problem | { draft: boolean } => {
    const selected = numberedPullOf(worktree, repository, number);
    if ("reason" in selected) return selected;
    const { pull, differing } = selected;
    if (differing.length || headShaOf(pull) !== commit)
      return { reason: "pr-mismatch", detail: `Expected ${url} at ${commit}.` };
    return { draft: pull.draft === true };
  };
  const before = readHead();
  if ("reason" in before) return stop(before);
  const target = [String(number), "--repo", repository];
  const result = runQuiet(
    "gh",
    ["pr", "checks", ...target, "--json", "name,bucket,link"],
    worktree,
  );
  const current = readHead();
  if ("reason" in current) return stop(current);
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
  const checks = checksOf(result);
  if ("reason" in checks) {
    const next = resumeWith(worktree, "ci-complete", "--verify", ref);
    switch (checks.reason) {
      case "checks-pending":
        return stop({ ...checks, next }, { listen: listenForCI(url) });
      case "checks-failed":
        return stop(checks, {
          number,
          url,
          commit,
          failures: checks.failures,
          retry: next.args,
          ...(current.draft && { warning: "The PR is a draft." }),
        });
      default:
        return stop(checks);
    }
  }

  const localChanges =
    git(["rev-parse", "HEAD"], worktree) !== commit ||
    uncommittedOf(worktree) !== "";
  const warning = [
    current.draft && "The PR is a draft.",
    localChanges &&
      "CI covers only the published commit. The local worktree differs or could not be read.",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    action: "verify",
    ok: true,
    number,
    url,
    commit,
    checks,
    ...(warning && { warning }),
    next: guide("report", "publication-verified"),
  };
};
