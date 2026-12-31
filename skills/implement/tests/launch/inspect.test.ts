import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import test from "node:test";
import {
  implementAndFinalize,
  assertSucceeded,
  checkedPackage,
  commitToBase,
  fakeClaude,
  SESSION_CHANGE,
  SESSION_REPLY,
  git,
  fixture,
  run,
  prepare,
  outputOf,
  assertStopped,
  worktreeOf,
  fakeReviewer,
  SELF_OPTIONAL,
  rejected,
  judging,
  allStates,
  BOTH_OPEN,
  reviewOut,
  prepared,
  launchFile,
  launchPathOf,
  useLaunchFixture,
  storedLaunch,
} from "../fixtures/launcher.ts";

useLaunchFixture();

test("inspect reads all rounds and chronological reports without changing the record", () => {
  const f = prepared();
  const worktree = worktreeOf(f);
  const inspect = () => {
    const { summary } = assertSucceeded(
      run(f, ["resume", worktree, "--inspect", "local"]),
    );
    return summary as Record<string, unknown>;
  };
  const empty = inspect();
  assert.equal(empty.repository, "owner/repo");
  assert.equal(empty.issue, 42);
  assert.equal(empty.worktree, worktree);
  assert.equal(empty.head, git(worktree, "rev-parse", "HEAD"));
  assert.equal(empty.last_publication, null);
  assert.deepEqual(empty.verified, { self: null, independent: null });
  assert.equal(empty.report, null);
  assert.equal(empty.reviews, null);
  assert.equal(empty.recorded_runs, null);
  assert.equal(empty.unresolved, null);
  assert.equal(empty.last_check, null);
  assert.equal(empty.last_capture, null);
  const record = {
    ...storedLaunch(f),
    implement: { reply: "first", at: "2026-01-01" },
    repairs: [
      { reply: "fix", at: "2026-01-02" },
      { reply: "", at: "2026-01-05" },
    ],
    rereads: [{ reply: "latest", at: "2026-01-04" }],
    continues: [{ reply: "continued", at: "2026-01-03" }],
    checks: [
      { log_tail: "old" },
      {
        outcome: "failed",
        tree: git(worktree, "rev-parse", "HEAD^{tree}"),
        log_tail: "test failed",
      },
    ],
    captures: [{ log_tail: "old" }, { log_tail: "capture failed" }],
    publication: { commit: "a".repeat(40), number: 9 },
    reviews: [
      { round: 1, self: { verified: "old" } },
      { round: 2, independent: { verified: "checked" } },
    ],
  };
  const before = JSON.stringify(record);
  writeFileSync(launchPathOf(f), before);
  const summary = inspect();
  assert.equal(summary.head, git(worktree, "rev-parse", "HEAD"));
  assert.equal(summary.base, record.base);
  assert.deepEqual(summary.last_publication, record.publication);
  assert.deepEqual(summary.verified, { self: null, independent: "checked" });
  assert.deepEqual(summary.reviews, record.reviews);
  assert.deepEqual(
    [
      ...new Set(
        (summary.review_gaps as { round: number }[]).map(({ round }) => round),
      ),
    ],
    [1, 2],
  );
  assert.deepEqual(summary.last_check, record.checks[1]);
  assert.deepEqual(summary.last_capture, record.captures[1]);
  assert.equal(summary.report, "latest");
  assert.deepEqual(
    (summary.report_history as { reply: string }[]).map((row) => row.reply),
    ["first", "fix", "continued", "latest"],
  );
  assert.equal(launchFile(f), before);
  writeFileSync(launchPathOf(f), "{");
  assertStopped(run(f, { action: "inspect", worktree }), "not-prepared");
});

test("inspect only accepts a check on the reviewed tree", () => {
  const f = fixture();
  commitToBase(f, {
    ...checkedPackage("echo checked"),
  });
  assertSucceeded(prepare(f));
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAndFinalize(f));
  const initial = storedLaunch(f);
  const tree = git(worktreeOf(f), "rev-parse", "HEAD^{tree}");
  const installed = "b".repeat(40);
  const [check] = initial.checks;
  const capture = { tree, installed, outcome: "passed" };
  const inspect = (
    reviewed: string | null,
    checks: object[],
    captures: object[] = [],
  ) => {
    const reviews = [{ tree: reviewed, required: [], round: 1 }];
    writeFileSync(
      launchPathOf(f),
      JSON.stringify({ ...initial, checks, captures, reviews }),
    );
    return outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) }))
      .review_check;
  };
  assert.equal(inspect(tree, [check]), "passed");
  assert.equal(
    inspect(tree, [{ tree, outcome: "passed", exit_code: 0 }]),
    null,
  );
  assert.equal(inspect(installed, [check], [capture]), null);
  assert.equal(inspect(installed, [check]), null);
  assert.equal(
    inspect(installed, [check], [{ ...capture, tree: installed }]),
    null,
  );
  assert.equal(
    inspect(installed, [check], [{ ...capture, outcome: "failed" }]),
    null,
  );
  assert.equal(inspect(tree, [check, { tree, outcome: "failed" }]), null);
  assert.equal(inspect(null, [{ ...check, tree: null }]), null);
  assert.equal(inspect(tree, []), null);
});

test("inspect retains each unproven finding and marks the disputed resolution pending", () => {
  const f = rejected();
  fakeReviewer(f, {
    self: {
      reply: judging(
        "self-2",
        { "1-self-1": "open", "1-independent-1": "withdrawn" },
        [SELF_OPTIONAL],
      ),
    },
    independent: { reply: judging("ind-2", allStates("fixed")) },
  });
  reviewOut(f);
  const before = launchFile(f);
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.deepEqual(summary.review_gaps, []);
  assert.deepEqual(
    (summary.unresolved as Record<string, unknown>[]).map(
      ({ key, kind, problem }) => [key, kind, problem],
    ),
    [
      ["1-self-1", "pending", "p1"],
      ["1-self-2", "unproven", "p2"],
      ["2-self-1", "unproven", "p2"],
    ],
  );
  assert.equal(launchFile(f), before);
});

test("inspect joins later panel observations to a still required finding by key", () => {
  const f = rejected();
  fakeReviewer(f, BOTH_OPEN);
  reviewOut(f);
  const { reviews } = storedLaunch(f);
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  const item = (summary.unresolved as Record<string, unknown>[]).find(
    (x) => x.key === "1-self-1",
  );
  assert.equal(item?.kind, "required");
  assert.deepEqual(
    item?.observations,
    reviews.map(({ round, tree, panel }: Record<string, unknown>) => {
      const reports = (
        panel as { stages: { cases: { key: string; check: unknown }[] }[] }
      ).stages.at(-1)!.cases;
      return {
        round,
        tree,
        treatment: reports.find((x) => x.key === "1-self-1")!.check,
      };
    }),
  );
  assert.deepEqual(item?.proof, reviews[0].self.findings[0].proof);
});

test("inspect reports a missing panel without reconstructing judgments or clearing earlier findings", () => {
  const f = rejected();
  fakeReviewer(f, BOTH_OPEN);
  reviewOut(f);
  const stored = storedLaunch(f);
  const last = stored.reviews[1];
  delete last.panel;
  delete last.panel_seal;
  last.required = [];
  last.verdict = "accepted";
  writeFileSync(launchPathOf(f), JSON.stringify(stored));
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.deepEqual(summary.review_gaps, [{ round: 2, field: "panel" }]);
  assert.deepEqual(
    (summary.unresolved as Record<string, unknown>[]).map((x) => x.key),
    ["1-self-1", "1-self-2", "1-independent-1"],
  );
});
