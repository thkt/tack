import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  fakePublishGh,
  ghCallsOf,
  originBranchOf,
} from "./_publish-fixture.ts";
import {
  assertSucceeded,
  fakeReviewer,
  logLines,
  rewriteLaunch,
  shaped,
  committed,
  publishedReady,
  PR_URL,
  headOf,
  IMPLEMENTED,
  ISSUE_REPLY,
  assertStopped,
  fakeGh,
  fakeRounds,
  holdersOf,
  planCapture,
  fakeCapture,
  PNG,
  WRITE_PNG,
  fixture,
  refusing,
  launchRecord,
  launchEnv,
  outputOf,
  run,
  useLaunchFixture,
  worktreeOf,
  withMedia,
  type Fixture,
} from "./_launch-fixture.ts";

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
) => {
  const reply = run(f, [...args(result), ...flags]);
  assert.equal(reply.status, 0, reply.stdout + reply.stderr);
  return outputOf(reply);
};
const clean = (f: Fixture) =>
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    self: [{ reply: shaped("self-1") }],
    independent: [{ reply: shaped("ind-1") }],
  });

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
          join(import.meta.dirname, "../../scoping/scripts/verify-issue.ts"),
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
  const checks = ["--require-check", "--capture"];
  for (const flag of checks)
    assert.equal(args(first).filter((arg) => arg === flag).length, 1);
  fakeGh(f, { ...issue, comments: [{ body: "progress" }] });
  assertStopped(run(f, args(first)), "confirmation-mismatch");
  const latest = open();
  assert.equal(latest.issue_digest, first.issue_digest);
  assert.notEqual(latest.confirmation, first.confirmation);
  const waiting = assertSucceeded(
    run(
      f,
      args(latest).filter((arg) => !checks.includes(arg)),
    ),
  );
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
  assert.deepEqual(plan.required_flags, []);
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

test("agreement reads the Issue once per command and rechecks permission before creating a worktree", () => {
  const f = fresh();
  const plan = start(f);
  const gh = join(f.bin, "gh");
  const original = readFileSync(gh, "utf8");
  writeFileSync(
    gh,
    `#!/bin/sh
echo "$1 $2" >> "$LOGS/approval-reads"
if [ "$1" = repo ]; then
  if [ -f "$LOGS/checked" ]; then
    echo '{"nameWithOwner":"owner/repo","viewerPermission":"READ","defaultBranchRef":{"name":"main"}}'
    exit 0
  fi
  touch "$LOGS/checked"
fi
${original}`,
  );
  assertStopped(run(f, args(plan)), "no-permission");
  assert.deepEqual(logLines(f, "approval-reads"), [
    "repo view",
    "issue view",
    "repo view",
  ]);
  assert.equal(existsSync(worktreeOf(f)), false);
});

test("resume prepares, runs and shows the body, then separately confirms draft and ready", () => {
  const f = fresh();
  clean(f);
  const plan = start(f);
  const review = resume(f, plan);
  assert.ok(Number(plan.start_ms) > 0);
  assert.ok(Number(review.preparation_ms) > 0);
  assert.equal(condition(review), "publication-review");
  assert.equal(args(review)[2], "--publish");
  assert.match(String(review.body), /Closes #42/);
  const summary = review.summary as Record<string, unknown>;
  assert.deepEqual(summary.verdicts, ["accepted"]);
  for (const key of [
    "reviews",
    "usage_history",
    "stage_timing",
    "parallel_runs",
    "recorded_runs",
    "parallel_timing",
  ]) {
    assert.ok(!(key in summary), key);
  }
  const full = details(f);
  assert.deepEqual(full.reviews, launchRecord(worktreeOf(f)).reviews);
  assert.deepEqual(summary.verified, full.verified);
  assert.deepEqual(summary.implement_reply, full.implement_reply);
  assert.ok(JSON.stringify(summary).length < JSON.stringify(full).length);
  assert.deepEqual(summary.report, { reply: "finished" });
  assert.equal(originBranchOf(f), null);
  fakePublishGh(f);
  const invalid = args(review).with(-1, "a".repeat(64));
  assertStopped(run(f, invalid), "confirmation-mismatch");
  assert.equal(originBranchOf(f), null);
  const draft = resume(f, review);
  assert.equal(condition(draft), "post-publication-checks");
  assert.equal(originBranchOf(f), review.commit);
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.ok(ghCallsOf(f, "checks").length);
  assert.equal(ghCallsOf(f, "ready").length, 0);
  assertStopped(run(f, args(review)), "confirmation-mismatch");
  assertStopped(
    run(f, args(draft).with(-1, "b".repeat(64))),
    "confirmation-mismatch",
  );
  assert.equal(ghCallsOf(f, "ready").length, 0);
  const done = resume(f, draft);
  assert.equal(done.switched, true);
  const { stage_timing } = details(f) as ReturnType<
    typeof import("../scripts/stage-timing.ts").stageTimingOf
  >;
  assert.deepEqual(
    stage_timing.history
      .filter((row) => row.stage === "publish" || row.stage === "ready")
      .map((row) => [row.stage, row.status]),
    [
      ["publish", "failed"],
      ["publish", "passed"],
      ["publish", "failed"],
      ["ready", "failed"],
      ["ready", "passed"],
    ],
  );
  const publication = (
    done.summary as { last_publication: { commit: string; url: string } }
  ).last_publication;
  assert.equal(publication.commit, review.commit);
  assert.equal(publication.url, PR_URL);
  assert.equal(ghCallsOf(f, "ready").length, 1);
});

test("recover review reuses the publication across rounds until either review changes its evidence", () => {
  const f = committed();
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
    assertSucceeded(run(f, ["resume", worktree, "--recover", "review"]));
    const result = assertSucceeded(run(f, ["resume", worktree]));
    assert.equal(result.tree, first.tree);
    return result;
  };
  assert.equal(revisit("self-1 checked", "ind-1 checked").body, first.body);
  assert.equal(logLines(f, "body-inputs").length, 1);
  revisit("printing unverified", "ind-1 checked");
  assert.equal(logLines(f, "body-inputs").length, 2);
  revisit("printing unverified", "CI unverified");
  const inputs = logLines(f, "body-inputs");
  assert.equal(inputs.length, 3);
  assert.match(inputs[2], /printing unverified/);
  assert.match(inputs[2], /CI unverified/);
  const usage = (
    details(f) as { usage_history: { action: string; round: number }[] }
  ).usage_history;
  assert.deepEqual(
    usage.filter((row) => row.action === "body").map((row) => row.round),
    [1, 3, 4],
  );
});

test("--publish refuses a stale publication key without generating or sending", () => {
  const f = committed();
  const draft = assertSucceeded(run(f, ["resume", worktreeOf(f)]));
  const before = logLines(f, "body-inputs");
  rewriteLaunch(f, (stored) => ({
    ...stored,
    publication_body: {
      ...(stored.publication_body as object),
      key: "0".repeat(64),
    },
  }));
  fakePublishGh(f);
  const result = run(f, args(draft));
  assert.deepEqual(logLines(f, "body-inputs"), before);
  assertStopped(result, "no-assessments");
  assert.equal(originBranchOf(f), null);
  assert.deepEqual(ghCallsOf(f, "create"), []);
  assert.deepEqual(ghCallsOf(f, "edit"), []);
});

test("local-only stays local on existing work and capture pauses before implementation", () => {
  const f = fresh();
  clean(f);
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
  assert.match(String(enabled.body), /Closes #42/);
  assert.equal(originBranchOf(f), null);
  const capture = resume(f, start(f), "--capture");
  assert.equal(condition(capture), "capture-script");
  assert.match(String(capture.capture_script), /capture\.ts$/);
  assert.equal(launchRecord(worktreeOf(f)).capture_required, true);
  assert.equal(originBranchOf(f), null);
});

test("pending checks and recovery after a draft never offer a second publication", () => {
  const f = committed();
  fakePublishGh(f, {
    checks: {
      stdout: '[{"name":"ci","state":"PENDING","bucket":"pending"}]',
      status: 8,
    },
  });
  const review = outputOf(run(f, ["resume", worktreeOf(f)]));
  const pending = assertStopped(
    run(f, args(review)),
    "checks-pending",
    "resume",
  );
  assert.equal(condition(pending), "ci-complete");
  assertStopped(run(f, args(pending)), "checks-pending", "resume");
  assertStopped(run(f, ["resume", worktreeOf(f)]), "checks-pending", "resume");
  assert.equal(ghCallsOf(f, "create").length, 1);
  assert.equal(ghCallsOf(f, "ready").length, 0);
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

test("manual media verification for this draft still requires a separate ready decision", () => {
  const f = withMedia();
  fakePublishGh(f);
  const attempt = (args: string[]) =>
    run(f, args, { PLAYWRIGHT_BROWSERS_PATH: f.logs });
  const review = outputOf(attempt(["resume", worktreeOf(f)]));
  const blocked = assertStopped(
    attempt(args(review)),
    "media-unverified",
    "resume",
  );
  assert.equal(condition(blocked), "media-review");
  const verified = outputOf(attempt(args(blocked)));
  assert.equal(condition(verified), "post-publication-checks");
  assert.equal(verified.ok, true);
  assert.deepEqual(ghCallsOf(f, "ready"), []);
  const stale = args(verified).with(-1, "b".repeat(64));
  assertStopped(attempt(stale), "confirmation-mismatch");
  assert.deepEqual(ghCallsOf(f, "ready"), []);
  assert.equal(outputOf(attempt(args(verified))).switched, true);
});

test("resume can inspect a prepared worktree without running it or publishing", () => {
  const f = fresh();
  const capture = resume(f, start(f), "--capture");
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
  assert.equal(reply.status, 0);
  const snapshot = outputOf(reply).summary as Record<string, unknown>;
  assert.equal(snapshot.capture_script, capture.capture_script);
  assert.equal(snapshot.recorded_runs, null);
  assert.deepEqual(launchRecord(worktreeOf(f)), before);
  assert.equal(originBranchOf(f), null);
});

test("publication inspection only reports, and recovery records the existing draft without sending it again", () => {
  const f = publishedReady();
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
    run(f, args(review)),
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
        typeof import("../scripts/stage-timing.ts").stageTimingOf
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
  assert.equal(launchRecord(worktree).publications, undefined);
  const recorded = run(f, args(blocked));
  assert.equal(recorded.status, 0, recorded.stdout + recorded.stderr);
  const result = outputOf(recorded);
  assert.deepEqual(args(result), ["resume", worktree]);
  const records = launchRecord(worktree).publications as {
    url: string;
    commit: string;
  }[];
  assert.equal(records.length, 1);
  assert.equal(records[0].url, PR_URL);
  assert.equal(records[0].commit, headOf(f));
  assert.equal(originBranchOf(f), remote);
});

test("reagreement reads once under lock and reuses capture setup only for the same Issue", () => {
  const f = fresh();
  const issue = {
    ...ISSUE_REPLY,
    body: ISSUE_REPLY.body + "\n## 検証\n- 撮影必須",
  };
  fakeGh(f, issue);
  const first = resume(f, start(f, "--no-publish"));
  assert.ok(first.capture_script);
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
  assert.equal(resume(f, start(f)).capture_script, first.capture_script);
  planCapture(f, "export default () => '360px'");
  writeFileSync(join(f.logs, "shot.png"), PNG);
  fakeCapture(f, WRITE_PNG);
  clean(f);
  const result = resume(f, start(f));
  assert.equal(result.capture_script, undefined);
  assert.ok((result.summary as Record<string, unknown>).last_capture);
  assert.deepEqual(logLines(f, "capture-calls"), ["call"]);
  assert.equal(launchRecord(worktreeOf(f)).no_publish, true);
});

test("resume saves stricter limits before waiting for the capture script", () => {
  const f = fresh();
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
});
