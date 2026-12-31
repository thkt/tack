import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  fakePublishGh,
  ghCallsOf,
  originBranchOf,
} from "../publish/fixture.ts";
import {
  assertSucceeded,
  fakeReviewer,
  checkedPackage,
  commitToBase,
  rewriteLaunch,
  shaped,
  git,
  headOf,
  CLEAN_REVIEWS,
  CLEAN_RUN,
  REAGREEMENT,
  twoReviews,
  IMPLEMENTED,
  ISSUE_REPLY,
  REPO_REPLY,
  assertStopped,
  fakeGh,
  fakeRounds,
  roundCalls,
  roundWorker,
  prepare,
  fixture,
  refusing,
  launchRecord,
  launchEnv,
  outputOf,
  review,
  run,
  useLaunchFixture,
  worktreeOf,
  type Fixture,
} from "../fixtures/launcher.ts";
import { rejectCommit } from "./fixture.ts";
import { logLines } from "../fixtures/command.ts";
import {
  verifiedCommit,
  submitBody,
  PUBLISHED,
  matchingPull,
  withPulls,
  PR_URL,
} from "../fixtures/publish.ts";
import { holdersOf } from "../fixtures/process.ts";
import {
  planCapture,
  fakeCapture,
  PNG,
  WRITE_PNG,
} from "../fixtures/capture.ts";
import { stubBun } from "../verification/fixtures/setup.ts";

useLaunchFixture();

const details = (f: Fixture) =>
  assertSucceeded(run(f, ["resume", worktreeOf(f), "--inspect", "local"]))
    .summary as Record<string, unknown>;

const fresh = () => {
  const f = fixture();
  refusing(f, "claude");
  fakeGh(f, { ...ISSUE_REPLY, comments: [] });
  return f;
};

const start = (f: Fixture, ...flags: string[]) =>
  outputOf(run(f, ["start", "42", "--repo", f.repo, ...flags]));
const args = (result: Record<string, unknown>) =>
  (result.next as { args: string[] }).args;
const condition = (result: Record<string, unknown>) =>
  (result.next as { condition: string }).condition;
const resume = (
  f: Fixture,
  result: Record<string, unknown>,
  ...flags: string[]
) => assertSucceeded(run(f, [...args(result), ...flags]));
test("start asks before reopening or correcting the Issue title", () => {
  const f = fresh();
  for (const [change, reason] of [
    [{ state: "CLOSED" }, "issue-not-open"],
    [{ title: "Untyped" }, "issue-untyped"],
  ] as const) {
    fakeGh(f, { ...ISSUE_REPLY, ...change });
    assertStopped(run(f, ["start", "42", "--repo", f.repo]), reason, "ask");
  }
  assert.equal(existsSync(worktreeOf(f)), false);
});

test("start refuses a PR or an Issue from another repository with the same number", () => {
  const f = fresh();
  for (const url of [
    "https://github.com/owner/repo/pull/42",
    "https://github.com/other/repo/issues/42",
  ]) {
    fakeGh(f, { ...ISSUE_REPLY, comments: [], url });
    assertStopped(
      run(f, ["start", "42", "--repo", f.repo]),
      "issue-unreadable",
    );
  }
});

test("the verified Issue URL carries the agreed checks into local implementation", () => {
  const f = fresh();
  commitToBase(f, checkedPackage("echo checked"));
  stubBun(f);
  fakeRounds(f, CLEAN_RUN);
  const issue = {
    ...ISSUE_REPLY,
    body:
      ISSUE_REPLY.body +
      "\n## 完了条件\n- Saved\n## 検証\n- ローカル検査必須\n- 撮影必須",
  };
  fakeGh(f, issue);
  const file = join(f.logs, "issue.md");
  writeFileSync(file, issue.body);
  const scope = (...params: string[]) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          join(import.meta.dirname, "../../../scoping/scripts/verify-issue.ts"),
          ...params,
        ],
        { cwd: f.repo, env: launchEnv(f), encoding: "utf8" },
      ),
    );
  const draft = scope("--draft", issue.title, file);
  assert.deepEqual(draft.missing_sections, []);
  assert.equal(draft.check_required, true);
  assert.equal(draft.capture_required, true);
  const published = scope("owner/repo", issue.url, issue.title, file);
  assert.deepEqual(published, { url: issue.url, state: "OPEN" });
  const open = () =>
    assertSucceeded(
      run(f, ["start", published.url, "--repo", f.repo, "--no-publish"]),
    );
  const first = open();
  assert.deepEqual(first.optional_flags, []);
  assert.deepEqual(first.citable_lines, draft.citable_lines);
  assert.deepEqual(first.missing_sections, []);
  assert.deepEqual(first.verification, { body: issue.body, base: first.base });
  assert.equal(first.check_required, true);
  assert.equal(first.capture_required, true);
  assert.ok(!args(first).includes("--require-check"));
  assert.ok(!args(first).includes("--capture"));
  fakeGh(f, { ...issue, comments: [{ body: "progress" }] });
  assertStopped(run(f, args(first)), "confirmation-mismatch");
  const latest = open();
  assert.equal(latest.issue_digest, first.issue_digest);
  assert.notEqual(latest.confirmation, first.confirmation);
  const waiting = assertSucceeded(run(f, args(latest)));
  assert.ok(waiting.capture_script);
  const stored = launchRecord(worktreeOf(f));
  assert.equal(stored.check_required, true);
  assert.equal(stored.capture_required, true);
  assert.equal(stored.no_publish, true);
});

test("start shows comments before preparation and refuses another repository or changed agreement", () => {
  const f = fresh();
  fakeGh(f, { ...ISSUE_REPLY, comments: [{ body: "decision" }] });
  assertStopped(
    run(f, [
      "start",
      "https://github.com/other/repo/issues/42",
      "--repo",
      f.repo,
    ]),
    "repository-mismatch",
  );
  const plan = start(f);
  assert.equal(condition(plan), "agreement");
  assert.deepEqual(plan.optional_flags, ["--require-check", "--capture"]);
  assert.deepEqual(plan.comments, [{ body: "decision" }]);
  assert.equal(plan.check, null);
  assert.deepEqual(plan.missing_sections, ["完了条件"]);
  assert.deepEqual(
    plan.citable_lines,
    ISSUE_REPLY.body.split("\n").filter((line) => line.startsWith("- ")),
  );
  assert.ok(!args(plan).includes("--require-check"));
  assert.equal(existsSync(worktreeOf(f)), false);

  fakeGh(f, {
    ...ISSUE_REPLY,
    body: ISSUE_REPLY.body + " updated",
    comments: [{ body: "decision" }],
  });
  assertStopped(run(f, args(plan)), "confirmation-mismatch");
  assert.equal(existsSync(worktreeOf(f)), false);
});

test("read access alone is enough to start, agree and finish local work", () => {
  const f = fresh();
  fakeRounds(f, CLEAN_RUN);
  fakeGh(
    f,
    { ...ISSUE_REPLY, comments: [] },
    { ...REPO_REPLY, viewerPermission: "READ" },
  );
  const local = resume(f, start(f, "--no-publish"));
  assert.equal(condition(local), "local-only");
  assert.equal((local.summary as { head: string }).head, headOf(f));
  assert.equal(originBranchOf(f), null);
});

test("resume requests Markdown, publishes once and leaves CI to a separate verification", () => {
  const f = fresh();
  fakeRounds(f, CLEAN_RUN);
  const plan = start(f);
  const request = resume(f, plan);
  assert.equal(condition(request), "publication-body");
  assert.equal(args(request)[2], "--publish");
  assert.equal(request.body, undefined);
  assert.equal(originBranchOf(f), null);
  assert.ok(Number(plan.start_ms) > 0);
  assert.ok(Number(request.preparation_ms) > 0);
  const summary = request.summary as Record<string, unknown>;
  assert.deepEqual(summary.verdicts, ["accepted"]);
  for (const key of [
    "reviews",
    "usage_history",
    "stage_timing",
    "attempts",
    "recorded_runs",
  ]) {
    assert.ok(!(key in summary), key);
  }
  const full = details(f);
  assert.deepEqual(full.reviews, launchRecord(worktreeOf(f)).reviews);
  assert.deepEqual(summary.verified, full.verified);
  assert.equal(summary.report, full.report);
  assert.ok(!("report_history" in summary));
  assert.ok(JSON.stringify(summary).length < JSON.stringify(full).length);
  assert.deepEqual(summary.report, "finished");
  assert.equal(originBranchOf(f), null);
  fakePublishGh(f);
  const invalid = args(request).with(-1, "a".repeat(64));
  assertStopped(
    run(f, invalid, {}, JSON.stringify(PUBLISHED)),
    "confirmation-mismatch",
  );
  assertStopped(run(f, args(request), {}, "{"), "publication-body-required");
  assert.equal(originBranchOf(f), null);
  const sent = assertSucceeded(
    submitBody(f, request, { body: "## 動作確認\n\n- 保存できる" }),
  );
  assert.equal(condition(sent), "publication-sent");
  assert.equal(originBranchOf(f), request.commit);
  const creates = ghCallsOf(f, "create");
  assert.equal(creates.length, 1);
  assert.ok(!creates[0].args.includes("--draft"));
  assert.match(String(creates[0].body), /Closes #42.*保存できる/s);
  assert.equal(ghCallsOf(f, "checks").length, 0);
  assertStopped(submitBody(f, request), "confirmation-mismatch");
  const done = resume(f, sent);
  assert.equal(condition(done), "publication-verified");
  assert.equal(args(done), undefined);
  assert.equal(ghCallsOf(f, "checks").length, 1);
  assert.deepEqual(ghCallsOf(f, "ready"), []);
  const { stage_timing } = details(f) as ReturnType<
    typeof import("../../scripts/timing.ts").stageTimingOf
  >;
  assert.deepEqual(
    stage_timing.history
      .filter((row) => row.stage === "publish")
      .map((row) => [row.stage, row.status]),
    [
      ["publish", "failed"],
      ["publish", "failed"],
      ["publish", "passed"],
      ["publish", "failed"],
    ],
  );
  const publication = (sent.summary as { last_publication: { commit: string } })
    .last_publication;
  assert.equal(publication.commit, request.commit);
  assert.equal(done.url, PR_URL);
});

test("resume reuses the publication across rounds until either review changes its evidence", () => {
  const f = verifiedCommit();
  const worktree = worktreeOf(f);
  const first = assertSucceeded(run(f, ["resume", worktree]));
  const revisit = (self: string, independent: string) => {
    const answer = (session: string, verified: string) => ({
      reply: {
        ...shaped(session),
        structured_output: { findings: [], verified },
      },
    });
    fakeReviewer(f, {
      self: answer("self-1", self),
      independent: answer("ind-1", independent),
    });
    assertSucceeded(review(f));
    const result = assertSucceeded(run(f, ["resume", worktree]));
    assert.equal(result.tree, first.tree);
    return result;
  };
  assert.deepEqual(
    args(revisit("self-1 checked", "ind-1 checked")),
    args(first),
  );
  const second = revisit("printing unverified", "ind-1 checked");
  assert.equal(condition(second), "publication-body");
  const third = revisit("printing unverified", "CI unverified");
  assert.partialDeepStrictEqual(third.evidence, {
    self: "printing unverified",
    independent: "CI unverified",
  });
  fakePublishGh(f);
  assertStopped(submitBody(f, second), "confirmation-mismatch");
  const accepted = assertSucceeded(submitBody(f, third));
  assert.equal(accepted.commit, first.commit);
  const usage = (details(f) as { usage_history: { action: string }[] })
    .usage_history;
  assert.ok(!usage.some((row) => row.action === "body"));
});

test("--publish accepts a model change without another approval", () => {
  const f = verifiedCommit();
  const worktree = worktreeOf(f);
  const preview = assertSucceeded(run(f, ["resume", worktree]));
  rewriteLaunch(f, (stored) => ({ ...stored, model: "another-model" }));
  fakePublishGh(f);
  assert.equal(
    condition(assertSucceeded(submitBody(f, preview))),
    "publication-sent",
  );
  assert.equal(originBranchOf(f), preview.commit);
});

test("a tampered delivery digest cannot be used for recovery or replace the submitted body", () => {
  const f = verifiedCommit();
  const root = worktreeOf(f);
  const request = assertSucceeded(run(f, ["resume", root]));
  fakePublishGh(f);
  const sent = assertSucceeded(submitBody(f, request));
  assert.equal(sent.commit, request.commit);
  rewriteLaunch(f, (stored) => ({
    ...stored,
    publication_digest: "invalid",
  }));
  assertStopped(
    run(f, ["resume", root, "--recover", "published"]),
    "publication-body-required",
  );
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.deepEqual(ghCallsOf(f, "edit"), []);
});

test("re-agreement rejects replacing saved evidence with the derived review before changing permissions", () => {
  const f = fresh();
  fakeRounds(f, CLEAN_RUN);
  resume(f, start(f, "--no-publish"));
  const plan = start(f);
  const projected = launchRecord(worktreeOf(f));
  rewriteLaunch(f, () => projected);
  const result = run(f, [...args(plan), "--allow-publish"]);
  assert.equal(launchRecord(worktreeOf(f)).no_publish, true);
  assertStopped(result, "confirmation-mismatch");
  const retry = start(f);
  assertStopped(
    run(f, [...args(retry), "--allow-publish"]),
    "review-inconsistent",
  );
  assert.equal(launchRecord(worktreeOf(f)).no_publish, true);
});

test("local-only stays local on existing work and capture pauses before the next review", () => {
  const f = fresh();
  fakeRounds(f, CLEAN_RUN);
  const local = resume(f, start(f, "--no-publish"));
  assert.equal((local.next as { action: string }).action, "report");
  assert.equal(local.body, undefined);
  assert.equal((local.summary as { no_publish: boolean }).no_publish, true);
  const summary = local.summary as Record<string, unknown>;
  assert.equal(summary.worktree, worktreeOf(f));
  assert.equal(summary.head, headOf(f));
  assert.equal(summary.provider, "claude");
  assert.deepEqual(summary.verdicts, ["accepted"]);
  const existing = start(f);
  assert.ok((existing.optional_flags as string[]).includes("--allow-publish"));
  const again = resume(f, existing);
  assert.equal((again.next as { action: string }).action, "report");
  assert.equal(originBranchOf(f), null);
  const enabled = resume(f, start(f), "--allow-publish");
  assert.equal(condition(enabled), "publication-body");
  assert.equal(args(enabled)[2], "--publish");
  assert.equal(originBranchOf(f), null);
  const capture = resume(f, start(f), "--capture");
  assert.equal(condition(capture), "capture-script");
  assert.match(String(capture.capture_script), /capture\.ts$/);
  assert.equal(launchRecord(worktreeOf(f)).capture_required, true);
  assert.equal(originBranchOf(f), null);
});

test("pending checks and recovery after publication never offer a second publication", () => {
  const f = verifiedCommit();
  fakePublishGh(f, {
    checks: {
      stdout: '[{"name":"ci","state":"PENDING","bucket":"pending"}]',
      status: 8,
    },
  });
  const review = outputOf(run(f, ["resume", worktreeOf(f)]));
  const pending = assertStopped(
    run(f, args(assertSucceeded(submitBody(f, review)))),
    "checks-pending",
    "resume",
  );
  assert.equal(condition(pending), "ci-complete");
  assert.deepEqual(pending.listen, [
    "gh",
    "event",
    "listen",
    "--resource",
    PR_URL,
    "--event",
    "com.github.pull_request.check_suite.status.changed.v1",
    "--event",
    "com.github.pull_request.head.changed.v1",
    "--event",
    "com.github.pull_request.state.changed.v1",
    "--follow",
    "--timeout",
    "30m",
  ]);
  assert.deepEqual(args(pending), [
    "resume",
    worktreeOf(f),
    "--verify",
    `9@${headOf(f)}`,
  ]);
  rewriteLaunch(f, (stored) => ({ ...stored, model: "another-model" }));
  assertStopped(run(f, args(pending)), "checks-pending", "resume");
  assertStopped(run(f, ["resume", worktreeOf(f)]), "checks-pending", "resume");
  rewriteLaunch(f, (stored) => ({
    ...stored,
    publication: {
      ...(stored.publication as object),
      body_digest: "a".repeat(64),
    },
  }));
  assertStopped(run(f, args(pending)), "checks-pending");
  assertStopped(
    run(f, args(pending).with(-1, "9@" + "0".repeat(40))),
    "confirmation-mismatch",
  );
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.equal(ghCallsOf(f, "ready").length, 0);
});

test("CI retry checks the published commit even after local work moves to a dirty branch", () => {
  const f = verifiedCommit();
  const root = worktreeOf(f);
  fakePublishGh(f, {
    checks: { stdout: '[{"name":"ci","bucket":"pending"}]', status: 8 },
  });
  const review = assertSucceeded(run(f, ["resume", root]));
  const pending = assertStopped(
    run(f, args(assertSucceeded(submitBody(f, review)))),
    "checks-pending",
  );
  const commit = headOf(f);
  const body = ghCallsOf(f, "create")[0].body;
  assert.ok(body);
  fakePublishGh(f, { pr: { number: 9, body } });
  git(root, "switch", "-qc", "unrelated");
  writeFileSync(join(root, "new-local-file"), "do not publish");
  const ci = assertSucceeded(run(f, args(pending)));
  assert.equal(ci.listen, undefined);
  assert.equal(ci.commit, commit);
  assert.match(String(ci.warning), /published commit/);
  assert.deepEqual(ghCallsOf(f, "edit"), []);
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.equal(
    readFileSync(join(root, "new-local-file"), "utf8"),
    "do not publish",
  );
});

test("a local-only agreement cannot lose its restriction or confirm another worktree", () => {
  const f = fresh();
  const plan = start(f, "--no-publish");
  assertStopped(run(f, args(plan).slice(0, -1)), "confirmation-mismatch");
  assert.equal(existsSync(worktreeOf(f)), false);
  const other = fresh();
  assertStopped(
    run(other, ["resume", worktreeOf(other), ...args(plan).slice(2)]),
    "confirmation-mismatch",
  );
  assert.equal(existsSync(worktreeOf(other)), false);
});

test("uploaded media finish publication without a browser or a second write", () => {
  const f = verifiedCommit(true);
  fakePublishGh(f);
  const attempt = (args: string[]) =>
    run(
      f,
      args,
      { PLAYWRIGHT_BROWSERS_PATH: f.logs },
      JSON.stringify(PUBLISHED),
    );
  const review = outputOf(attempt(["resume", worktreeOf(f)]));
  const sent = assertSucceeded(attempt(args(review)));
  const verified = assertSucceeded(attempt(args(sent)));
  assert.equal(
    condition(assertSucceeded(attempt(["resume", worktreeOf(f)]))),
    "publication-verified",
  );
  assert.equal(condition(verified), "publication-verified");
  assert.equal(args(verified), undefined);
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.equal(ghCallsOf(f, "edit").length, 1);
  assert.deepEqual(ghCallsOf(f, "ready"), []);
});

test("resume can inspect a prepared worktree without running it or publishing", () => {
  const f = fresh();
  const capture = assertSucceeded(
    prepare(f, { restrictions: { capture_required: true } }),
  );
  const before = launchRecord(worktreeOf(f));
  const inspect = start(f).inspect as {
    local: string[];
    publication: string[];
  };
  assert.deepEqual(inspect.publication, [
    "resume",
    worktreeOf(f),
    "--inspect",
    "publication",
  ]);
  const reply = run(f, inspect.local);
  const snapshot = assertSucceeded(reply).summary as Record<string, unknown>;
  assert.equal(snapshot.capture_script, capture.capture_script);
  assert.equal(snapshot.recorded_runs, null);
  assert.deepEqual(launchRecord(worktreeOf(f)), before);
  assert.equal(originBranchOf(f), null);
});

test("publication inspection only reports, and recovery records the existing PR without sending it again", () => {
  const f = verifiedCommit();
  withPulls(f, [matchingPull(f)]);
  const worktree = worktreeOf(f);
  const before = launchRecord(worktree);
  const remote = originBranchOf(f);
  const conflict = assertStopped(
    run(f, ["resume", worktree, "--inspect", "publication"]),
    "branch-pr-exists",
    "report",
  );
  assert.equal(args(conflict), undefined);
  assert.ok((conflict.summary as Record<string, unknown>).report);
  assert.equal(
    (conflict.summary as Record<string, unknown>).worktree,
    worktree,
  );
  assert.deepEqual(launchRecord(worktree), before);
  const review = outputOf(run(f, ["resume", worktree]));
  const beforeSummary = details(f);
  const blocked = assertStopped(
    submitBody(f, review),
    "branch-pr-exists",
    "verify",
  );
  assert.deepEqual(args(blocked), [
    "resume",
    worktree,
    "--recover",
    "published",
  ]);
  assert.deepEqual(blocked.summary, review.summary);
  const afterSummary = details(f);
  assert.deepEqual(
    { ...afterSummary, stage_timing: beforeSummary.stage_timing },
    beforeSummary,
  );
  const history = (summary: Record<string, unknown>) =>
    (
      summary.stage_timing as ReturnType<
        typeof import("../../scripts/timing.ts").stageTimingOf
      >["stage_timing"]
    ).history;
  const added = history(afterSummary).slice(history(beforeSummary).length);
  assert.deepEqual(history(afterSummary).slice(0, -2), history(beforeSummary));
  assert.deepEqual(
    added.map((row) => [row.stage, row.status]),
    [
      ["workflow", "failed"],
      ["publish", "failed"],
    ],
  );
  assert.equal(launchRecord(worktree).publication, undefined);
  const recorded = run(f, args(blocked));
  const result = assertSucceeded(recorded);
  assert.deepEqual(args(result), [
    "resume",
    worktree,
    "--verify",
    `9@${headOf(f)}`,
  ]);
  const records = launchRecord(worktree).publication as {
    number: number;
    commit: string;
  };
  assert.equal(records.number, 9);
  assert.equal(result.url, PR_URL);
  assert.equal(records.commit, headOf(f));
  assert.equal(originBranchOf(f), remote);
});

test("reagreement reads once under lock and reuses capture setup only for the same Issue", () => {
  const f = fresh();
  const issue = {
    ...ISSUE_REPLY,
    body: ISSUE_REPLY.body + "\n## 検証\n- 撮影必須",
  };
  fakeGh(f, issue);
  fakeRounds(f, CLEAN_RUN);
  const first = resume(f, start(f, "--no-publish"));
  assert.ok(first.capture_script);
  assert.ok(launchRecord(worktreeOf(f)).integration);
  const again = start(f);
  const gh = join(f.bin, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh
if [ "$1 $2" = "issue view" ]; then
  test -f "${holdersOf(f)}/$PPID.json" || exit 2
  echo read >> "$LOGS/reads"
fi
` + readFileSync(gh, "utf8"),
  );
  assert.equal(resume(f, again).capture_script, first.capture_script);
  assert.deepEqual(logLines(f, "reads"), ["read"]);
  planCapture(f);
  fakeGh(f, { ...issue, body: issue.body + "\n幅は360px" });
  fakeRounds(f, REAGREEMENT);
  const changed = resume(f, start(f));
  assert.ok(typeof changed.capture_script === "string");
  assert.notEqual(changed.capture_script, first.capture_script);
  writeFileSync(changed.capture_script, "export default () => '360px'");
  writeFileSync(join(f.logs, "shot.png"), PNG);
  fakeCapture(f, WRITE_PNG);
  const result = resume(f, start(f));
  assert.equal(result.capture_script, undefined);
  assert.ok((result.summary as Record<string, unknown>).last_capture);
  assert.deepEqual(logLines(f, "capture-calls"), ["call"]);
  assert.equal(launchRecord(worktreeOf(f)).no_publish, true);
});

test("resume saves stricter limits before waiting for the capture script", () => {
  const f = fresh();
  commitToBase(f, checkedPackage("echo checked"));
  stubBun(f);
  fakeRounds(f, CLEAN_RUN);
  resume(f, start(f), "--capture");
  const root = worktreeOf(f);
  const waiting = assertSucceeded(
    run(f, ["resume", root, "--no-publish", "--require-check"]),
  );
  assert.ok(waiting.capture_script);
  assertSucceeded(run(f, args(waiting)));
  const stored = launchRecord(root);
  assert.equal(stored.no_publish, true);
  assert.equal(stored.check_required, true);
  const plan = start(f);
  assert.deepEqual(plan.optional_flags, ["--allow-publish"]);
  assert.equal(plan.capture_required, true);
  assert.equal(plan.check_required, true);
});

test("same tree on a new commit requires new Markdown and links to that commit", () => {
  const f = verifiedCommit();
  const root = worktreeOf(f);
  const first = assertSucceeded(run(f, ["resume", root]));
  git(root, "commit", "--amend", "-qm", "new commit message");
  const request = assertSucceeded(run(f, ["resume", root]));
  assert.equal(request.tree, first.tree);
  assert.notEqual(request.commit, first.commit);
  assert.equal(condition(request), "publication-body");
  fakePublishGh(f);
  assertSucceeded(
    submitBody(f, request, {
      body: `Changed. [Usage](https://github.com/owner/repo/blob/${String(request.commit)}/README.md)`,
    }),
  );
  const next = ghCallsOf(f, "create")[0];
  assert.ok(
    String(next.body).includes("/blob/" + request.commit + "/README.md"),
  );
  assert.ok(!String(next.body).includes(String(first.commit)));
});

const redCheck = { stdout: '[{"name":"quality","bucket":"fail"}]', status: 1 };
const reason = "quality failed on uppercase input";
const continuePublished = (f: Fixture, commit: unknown) =>
  run(
    f,
    ["resume", worktreeOf(f), "--recover", "continue"],
    {},
    JSON.stringify({ commit, reason }),
  );
function failedPublication() {
  const f = verifiedCommit();
  fakePublishGh(f, { checks: redCheck });
  const preview = assertSucceeded(run(f, ["resume", worktreeOf(f)]));
  const failure = assertStopped(
    run(f, args(assertSucceeded(submitBody(f, preview)))),
    "checks-failed",
    "verify",
  );
  assert.deepEqual(failure.failures, [{ name: "quality" }]);
  assert.equal(args(failure), undefined);
  return { f, preview: ghCallsOf(f, "create")[0], failure };
}

test("CI can be checked again without starting work, and a changed PR blocks continuation", () => {
  const { f, preview, failure } = failedPublication();
  const head = headOf(f);
  const pr = { number: 9, body: String(preview.body) };
  fakePublishGh(f, { pr });
  assert.equal(assertSucceeded(run(f, failure.retry as string[])).commit, head);
  fakePublishGh(f, {
    pr,
    checks: redCheck,
    pulls: ["live", { live: { draft: true } }],
  });
  const draftFailure = assertStopped(
    run(f, failure.retry as string[]),
    "checks-failed",
  );
  assert.equal(args(draftFailure), undefined);
  assert.ok(draftFailure.warning);
  for (const live of [
    { draft: true },
    { body: "human edit" },
    { user: { login: "other" } },
  ]) {
    fakePublishGh(f, {
      pr,
      checks: redCheck,
      pulls: [{ live }],
    });
    assertStopped(
      continuePublished(f, head),
      live.body ? "body-changed" : "pr-mismatch",
    );
  }
  fakePublishGh(f, { pr, checks: redCheck });
  assertStopped(continuePublished(f, "0".repeat(40)), "confirmation-mismatch");
  rewriteLaunch(f, (stored) => ({ ...stored, no_publish: true }));
  assertStopped(continuePublished(f, head), "no-publish");
  assert.equal(headOf(f), head);
  assert.ok(!existsSync(join(f.logs, "continue-0-stdin")));
  assert.deepEqual(ghCallsOf(f, "edit"), []);
});

test("CI repair returns through review and updates the same PR exactly once", () => {
  const { f, preview, failure } = failedPublication();
  const head = headOf(f);
  fakeRounds(f, {
    continue: [{ change: true, reply: { session_id: "s-1", result: "fixed" } }],
    ...CLEAN_REVIEWS,
  });
  const fixed = assertSucceeded(continuePublished(f, failure.commit));
  assert.equal(headOf(f), head);
  assert.equal(originBranchOf(f), head);
  assert.equal(condition(fixed), "recovery-result");
  assert.ok(
    readFileSync(join(f.logs, "continue-0-stdin"), "utf8").includes(reason),
  );
  const request = resume(f, fixed);
  assert.notEqual(headOf(f), head);
  assert.equal(condition(request), "publication-body");
  fakePublishGh(f, { pr: { number: 9, body: String(preview.body) } });
  const updated = assertSucceeded(submitBody(f, request));
  assert.equal(updated.commit, headOf(f));
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.equal(ghCallsOf(f, "edit").length, 1);
  fakePublishGh(f, {
    pr: { number: 9, body: String(ghCallsOf(f, "edit")[0].body) },
  });
  const verified = resume(f, updated);
  assert.equal(verified.url, PR_URL);
  assert.equal(verified.commit, headOf(f));
  assert.equal(originBranchOf(f), headOf(f));
  assertStopped(continuePublished(f, failure.commit), "confirmation-mismatch");
});

test("an advanced base stops start, preserves local work and permits a separate local checkout", () => {
  const f = fresh();
  stubBun(f);
  assertSucceeded(prepare(f, { restrictions: { no_publish: true } }));
  const old = worktreeOf(f);
  const before = launchRecord(old);
  const agreed = start(f);
  writeFileSync(join(old, "pending"), "keep");
  commitToBase(f, checkedPackage("exit 0"));
  const latest = git(f.repo, "rev-parse", "HEAD");
  const stop = assertStopped(
    run(f, ["start", "42", "--repo", f.repo]),
    "base-changed",
    "ask",
  );
  assert.equal(stop.base, latest);
  assert.equal(stop.worktree, old);
  assert.equal(stop.existing_base, before.base);
  assert.equal(stop.no_publish, true);
  assertStopped(run(f, args(agreed)), "base-changed");
  assertSucceeded(run(f, ["resume", old, "--inspect", "local"]));
  const repo = join(f.root, "fresh");
  git(f.root, "clone", "-q", f.origin, repo);
  fakeRounds(f, CLEAN_RUN);
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", repo, "--no-publish"]),
  );
  assert.deepEqual(plan.check, ["bun", "run", "check:feedback"]);
  resume(f, plan);
  const record = launchRecord(String(plan.worktree));
  assert.equal(record.base, latest);
  assert.equal(record.no_publish, true);
  assert.deepEqual(launchRecord(old), before);
  assert.equal(readFileSync(join(old, "pending"), "utf8"), "keep");
});

const names = ["lint", "test:run", "test:dom", "typecheck", "build:check"];
function submission(failure?: string, rejectOnce = false) {
  const f = fresh();
  stubBun(f);
  const pkg = checkedPackage("exit 0");
  const manifest = JSON.parse(pkg["package.json"]);
  delete manifest.scripts["check:feedback"];
  manifest.scripts["check:development"] = "exit 0";
  for (const name of names)
    manifest.scripts[name] =
      `echo ${name} >> "${f.logs}/submission"; echo "$REIN_FULL $PWD" >> "${f.logs}/copies"; if [ "$CHECK_OFFLINE" = yes ]; then exit 5; fi; exit ${name === failure ? 5 : 0}`;
  commitToBase(f, {
    ...pkg,
    "package.json": JSON.stringify(manifest),
  });
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    ...twoReviews,
    continue: [{ reply: { session_id: "s-1", result: "unchanged" } }],
  });
  if (rejectOnce)
    rejectCommit(
      f,
      'if [ ! -f "$LOGS/rejected" ]; then touch "$LOGS/rejected"; exit 1; fi',
    );
  const plan = start(f, "--no-publish");
  const before = git(f.repo, "rev-parse", "HEAD");
  const result = run(f, [...args(plan), "--checks", names.join(",")]);
  const root = worktreeOf(f);
  const checks = launchRecord(root).checks as {
    script?: string;
    results: Record<string, number | null>;
  }[];
  return {
    f,
    before,
    result,
    root,
    checks,
    calls: () => logLines(f, "submission"),
  };
}
test("submission rejects changing a selected check or using shell syntax", () => {
  const f = fresh();
  const pkg = checkedPackage("exit 0");
  const manifest = JSON.parse(pkg["package.json"]);
  manifest.scripts["lint"] = manifest.scripts["lint;true"] = "exit 0";
  commitToBase(f, { ...pkg, "package.json": JSON.stringify(manifest) });
  const command = ["start", "42", "--repo", f.repo, "--no-publish", "--checks"];
  const plan = assertSucceeded(run(f, [...command, "lint"]));
  assert.deepEqual(plan.required_scripts, ["lint"]);
  const changed = args(plan).with(-1, "check:feedback");
  assertStopped(run(f, changed), "confirmation-mismatch");
  assert.equal(existsSync(worktreeOf(f)), false);
  const open = args(start(f, "--no-publish"));
  assertStopped(run(f, [...open, "--checks", "lint;true"]), "check-unverified");
  fakeGh(f, { ...ISSUE_REPLY, comments: [{ body: "updated" }] });
  assertStopped(run(f, [...open, "--checks", "lint"]), "confirmation-mismatch");
  assert.equal(existsSync(worktreeOf(f)), false);
});

test("a failed typecheck stops submission before commit without retrying", () => {
  const { result, root, before, checks, calls } = submission("typecheck");
  const stop = assertStopped(result, "check-failed");
  assert.ok(String(stop.detail).startsWith("typecheck exited 5 "));
  assert.equal(git(root, "rev-parse", "HEAD"), before);
  assert.equal(checks.length, 1);
  for (const check of checks)
    assert.deepEqual(check.results, {
      lint: 0,
      "test:run": 0,
      "test:dom": 0,
      typecheck: 5,
      "build:check": null,
    });
  assert.equal(checks.at(-1)?.script, "typecheck");
  const ran = names.slice(0, 4);
  assert.deepEqual(calls(), ran);
});
test("submission runs in one isolated copy and only repeats when the order changes", () => {
  const { f, result, root, before, checks, calls } = submission();
  assertSucceeded(result);
  assert.notEqual(git(root, "rev-parse", "HEAD"), before);
  assert.equal(checks.length, 1);
  assert.deepEqual(
    checks[0].results,
    Object.fromEntries(names.map((name) => [name, 0])),
  );
  assert.deepEqual(calls(), names);
  const copies = logLines(f, "copies");
  assert.equal(copies.length, names.length);
  assert.equal(new Set(copies).size, 1);
  assert.match(copies[0], /^1 \/./);
  assert.notEqual(copies[0], "1 " + root);
  assert.notEqual(copies[0], "1 " + f.repo);
  resume(f, start(f));
  assert.deepEqual(calls(), names);
  const reversed = names.toReversed();
  resume(f, start(f, "--checks", reversed.join(",")));
  assert.deepEqual(calls(), [...names, ...reversed]);
  assert.equal((launchRecord(root).checks as unknown[]).length, 2);
});

function rejectedSubmission() {
  const { f, result, root, before, calls } = submission(undefined, true);
  const retry = assertStopped(result, "commit-failed");
  assert.equal(headOf(f), before);
  assert.deepEqual(calls(), names);
  return { f, root, before, calls, retry: args(retry) };
}

test("retry after hook rejection rechecks before commit and skips checks after commit", () => {
  const { f, root, before, calls, retry } = rejectedSubmission();
  assertSucceeded(run(f, retry));
  assert.notEqual(headOf(f), before);
  assert.deepEqual(calls(), [...names, ...names]);
  assertSucceeded(run(f, ["resume", root], { CHECK_OFFLINE: "yes" }));
  assert.deepEqual(calls(), [...names, ...names]);
});

test("a previously passing check that fails on retry stops without calling a repair worker", () => {
  const { f, before, calls, retry } = rejectedSubmission();
  const blocked = assertStopped(
    run(f, retry, { CHECK_OFFLINE: "yes" }),
    "check-failed",
    "verify",
  );
  assert.equal(headOf(f), before);
  assert.deepEqual(calls(), [...names, names[0]]);
  assertSucceeded(run(f, args(blocked)));
  assert.notEqual(headOf(f), before);
  assert.deepEqual(calls(), [...names, names[0], ...names]);
  assert.ok(
    !roundCalls(f).some(({ role }) => role === "continue" || role === "repair"),
  );
});

test("renewed review starts isolation before the reviewer replies even after a passing check", () => {
  const { f, calls, retry } = rejectedSubmission();
  rewriteLaunch(f, (stored) => ({ ...stored, reviews: [] }));
  roundWorker(f, {
    beforeReply: String.raw`
if (role === "self") {
  const started = () => fs.readFileSync(logs + "/copies", "utf8").split("\n")[${names.length}]?.startsWith("1 ");
  if (!waitForValue(started, 5000)) process.exit(1);
}`,
  });
  assertSucceeded(run(f, retry));
  assert.equal(roundCalls(f).filter(({ role }) => role === "self").length, 2);
  assert.deepEqual(calls(), [...names, ...names]);
});
