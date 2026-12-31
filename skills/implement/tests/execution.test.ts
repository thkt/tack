import { verifiedAgreement } from "./fixtures/agreement.ts";
import { reviewPlan } from "../scripts/review/history.ts";
import { resumePlan } from "../scripts/workflow.ts";
import assert from "node:assert/strict";
import test from "node:test";
import * as fc from "fast-check";
import { availableParallelism } from "node:os";
import { runFiles, testJobs } from "../scripts/pool.ts";
import { progressStep, NO_USAGE, totalsAfter } from "../scripts/usage.ts";
import { preflight } from "../scripts/launch/preflight.ts";

test("acceptance tests and other checks use separate job limits", (t) => {
  const previous = process.env.LAUNCH_TEST_JOBS;
  t.after(() => {
    if (previous === undefined) delete process.env.LAUNCH_TEST_JOBS;
    else process.env.LAUNCH_TEST_JOBS = previous;
  });
  delete process.env.LAUNCH_TEST_JOBS;
  assert.equal(testJobs("acceptance"), Math.min(5, availableParallelism()));
  assert.equal(testJobs("independent"), Math.min(4, availableParallelism()));
  assert.equal(testJobs(), Math.min(4, availableParallelism()));
  process.env.LAUNCH_TEST_JOBS = "6";
  assert.equal(testJobs("acceptance"), 6);
  assert.equal(testJobs(), 4);
  assert.equal(testJobs("independent"), 4);
  process.env.LAUNCH_TEST_JOBS = "8";
  assert.equal(testJobs("acceptance"), 7);
  process.env.LAUNCH_TEST_JOBS = "1";
  assert.equal(testJobs("acceptance"), 1);
});

test("a blocked worker stops admission and waits for the outstanding report", async () => {
  const held = Promise.withResolvers<void>();
  const started: string[] = [];
  let closed = false;
  const completed: { path: string }[] = [];
  const run = async (path: string) => {
    started.push(path);
    if (path === "a") return "cannot run";
    await held.promise;
    return { path };
  };
  const result = runFiles(["a", "b", "c"], 2, run, completed).finally(() => {
    closed = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, false);
  held.resolve();
  assert.equal(await result, "cannot run");
  assert.deepEqual(started, ["a", "b"]);
  assert.deepEqual([...completed], [undefined, { path: "b" }]);
});

test("test failures keep their slot and do not suppress other files", async () => {
  const held = Promise.withResolvers<void>();
  const started: string[] = [];
  const results = await runFiles(
    ["a", "b", "c"],
    2,
    async (path) => {
      started.push(path);
      if (path === "a") await held.promise;
      if (path === "b") held.resolve();
      return { path, code: Number(path === "b") };
    },
    [],
    { c: 4, a: 2, b: "invalid" },
  );
  assert.deepEqual(started, ["c", "a", "b"]);
  assert.deepEqual(results, [
    { path: "a", code: 0 },
    { path: "b", code: 1 },
    { path: "c", code: 0 },
  ]);
});

test("only a matching worker blocked by a recognized condition rechecks it", () => {
  const prior = {
    stage: "draft",
    reason: "check-environment",
    condition: "cache",
  };
  const launch = {
    issue: 42,
    repository: "owner/repo",
    base: "base",
    branch: "feature",
    base_branch: "main",
    issue_digest: "digest",
  };
  assert.match(preflight("draft", launch, prior), /previously blocked cache/);
  for (const change of [
    { stage: "implement" },
    { reason: "exit" },
    { condition: "private" },
  ])
    assert.doesNotMatch(
      preflight("draft", launch, { ...prior, ...change }),
      /previously blocked/,
    );
});

test("only new worker usage and the final reviewer replies are charged", async () => {
  const reported = { cost_usd: 10, ok: true };
  assert.deepEqual(progressStep("claude", "implement", reported, {}), {
    ok: true,
  });
  assert.deepEqual(
    progressStep("claude", "review", reported, { cost_usd: 12 }),
    reported,
  );
  const reviews = { self: { cost_usd: 2 }, independent: { cost_usd: 3 } };
  assert.deepEqual(
    progressStep(
      "claude",
      "review",
      { ...reported, reviews },
      { cost_usd: 12 },
    ),
    { ok: true, cost_usd: 5 },
  );
  const tokens = (output_tokens: number) => ({
    usage: { ...NO_USAGE, output_tokens },
  });
  await fc.assert(
    fc.property(
      fc.nat(1000),
      fc.nat(1000),
      fc.nat(1000),
      (previous, calls, saved) => {
        const step = progressStep(
          "codex",
          "implement",
          { ok: true, ...tokens(saved) },
          tokens(calls),
        );
        assert.deepEqual(totalsAfter(tokens(previous), step), {
          total_usage: tokens(previous + calls).usage,
        });
      },
    ),
  );
});

test("unfinished work and changed agreements select implementation and reread", () => {
  const launch = {
    issue: 1,
    repository: "org/repo",
    branch: "fix",
    base: "base",
    base_branch: "main",
    issue_digest: "new",
  };
  const implement = {
    session_id: "worker",
    at: "now",
    issue_digest: "new",
    agreement_generation: 2,
  };
  const verified = verifiedAgreement("base", "new");
  const plan = (fields: object) =>
    resumePlan({
      launch,
      stored: { ...verified, implement, agreement_generation: 2, ...fields },
    });
  assert.deepEqual(plan({ pending_implementation: true }), {
    kind: "call",
    action: "implement",
  });
  for (const change of [
    { agreement_generation: 3 },
    { implement: { ...implement, issue_digest: "old" } },
    { verification: {} },
    { verification: undefined },
  ])
    assert.deepEqual(plan(change), { kind: "call", action: "reread" });
  assert.equal(plan({}), null);
});

test("only a current independent review can advance to final checks", () => {
  const review = {
    round: 1,
    tree: "tip",
    issue_digest: "issue",
    agreement_generation: 2,
    verdict: "accepted",
    required: [],
    self: { session_id: "self" },
    independent: { session_id: "other" },
  };
  const plan = (
    change: object,
    tree: string | null = "tip",
    fields: object = {},
  ) =>
    reviewPlan(
      {
        agreement_generation: 2,
        implement: { session_id: "worker", at: "now" },
        reviews: [{ ...review, ...change }],
        ...fields,
      },
      "issue",
      tree,
    ).kind;
  assert.equal(plan({}), "accept");
  for (const change of [
    { issue_digest: "old" },
    { agreement_generation: 1 },
    { independent: { session_id: "self" } },
    { independent: { session_id: "worker" } },
  ])
    assert.equal(plan(change), "review");
  assert.equal(plan({}, null), "review");
  const required = [{ key: "fix" }],
    pending = [{ key: "question" }];
  assert.equal(plan({ required, pending }), "repair");
  assert.equal(plan({ pending }), "stop");
  assert.equal(plan({ pending, required }, "edited"), "refresh");
  assert.equal(plan({ required }, "edited"), "review");
  assert.equal(
    plan({ required }, "tip", { repairs: [{ review_round: 1 }] }),
    "review",
  );
  assert.equal(
    plan({ pending }, "tip", { repairs: [{ review_round: 1 }] }),
    "refresh",
  );
});
