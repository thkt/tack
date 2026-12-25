import { reviewPlan } from "../scripts/review-history.ts";
import { resumePlan } from "../scripts/turns.ts";
import assert from "node:assert/strict";
import test from "node:test";
import * as fc from "fast-check";
import { baselinePool, runFiles } from "../scripts/test-pool.ts";
import { chargesFor, totalsAfter } from "../scripts/usage.ts";
import { recoveryFor } from "../scripts/preflight.ts";
import { mappingInput, mappingRuns } from "../scripts/integration.ts";
import { retryEligible, stableSnapshot } from "../scripts/retry.ts";

test("a blocked worker stops admission and waits for the outstanding report", async () => {
  const held = Promise.withResolvers<void>();
  const started: string[] = [];
  let closed = false;
  const completed = [{ path: "saved" }];
  const run = async (path: string) => {
    started.push(path);
    if (path === "a") return "cannot run";
    await held.promise;
    return { path };
  };
  const result = runFiles(["saved", "a", "b", "c"], 2, run, completed).finally(
    () => {
      closed = true;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, false);
  held.resolve();
  assert.equal(await result, "cannot run");
  assert.deepEqual(started, ["a", "b"]);
  assert.deepEqual(
    [...completed],
    [{ path: "saved" }, undefined, { path: "b" }],
  );
});

test("test failures keep their slot and do not suppress other files", async () => {
  const held = Promise.withResolvers<void>();
  const results = await runFiles(["a", "b", "c"], 2, async (path) => {
    if (path === "a") await held.promise;
    if (path === "b") held.resolve();
    return { path, code: Number(path === "b") };
  });
  assert.deepEqual(results, [
    { path: "a", code: 0 },
    { path: "b", code: 1 },
    { path: "c", code: 0 },
  ]);
});

test("mapping references restore summaries in each checkout's order", async () => {
  await fc.assert(
    fc.property(
      fc.array(
        fc.record({
          skip: fc.boolean(),
          required: fc.boolean(),
          warning: fc.boolean(),
          failed: fc.boolean(),
        }),
        { maxLength: 30 },
      ),
      (rows) => {
        const files = rows.map(({ skip }, i) => ({
          path: i + ".test.ts",
          code: 0,
          output: "",
          cases: [{ name: "case", skipped: skip, failed: false }],
        }));
        const joined = files.map((file, i) => ({
          ...file,
          output: rows[i].warning ? "warning" : "",
          code: Number(rows[i].failed),
        }));
        const summary = mappingRuns(
          files,
          files.toReversed(),
          joined,
          files.filter((_, i) => rows[i].required).map((file) => file.path),
        );
        const encoded: ReturnType<typeof mappingInput> = JSON.parse(
          JSON.stringify(mappingInput(summary)),
        );
        for (const side of [
          "independent",
          "implementation",
          "joined",
        ] as const) {
          const restored = encoded[side].map((entry) => {
            const row =
              typeof entry === "number" ? encoded.independent[entry] : entry;
            if (typeof entry === "number") assert.ok(Array.isArray(row));
            return Array.isArray(row)
              ? { path: row[0], identicalPassed: row[1], code: 0, output: "" }
              : row;
          });
          assert.deepEqual(restored, summary[side]);
        }
      },
    ),
  );
});

test("baseline slots move to the unfinished checkout without exceeding the shared limit", async () => {
  const gate = Promise.withResolvers<void>();
  const short = Promise.withResolvers<void>();
  const started: string[] = [];
  const pool = baselinePool(3)!;
  const early = runFiles(
    ["a", "b", "c", "d"],
    pool.independent,
    async (path) => {
      started.push(path);
      await gate.promise;
      return { path };
    },
  );
  assert.deepEqual(started, ["a", "b"]);
  const done = pool.run(
    () => early,
    (slots) =>
      runFiles(["e"], slots, async (path) => {
        started.push(path);
        await short.promise;
        return { path };
      }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["a", "b", "e"]);
  short.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["a", "b", "e", "c"]);
  gate.resolve();
  assert.deepEqual(await done, [
    [{ path: "a" }, { path: "b" }, { path: "c" }, { path: "d" }],
    [{ path: "e" }],
  ]);
});

test("a borrowed slot that blocks stops admission and drains its checkout", async () => {
  const held = Promise.withResolvers<void>();
  const started: string[] = [];
  let finished = false;
  const done = baselinePool(2)!
    .run(
      (slots) =>
        runFiles(["a", "b", "c"], slots, async (path) => {
          started.push(path);
          if (path === "b") throw new Error("blocked");
          await held.promise;
          return { path };
        }),
      (slots) => runFiles([], slots, async (path) => ({ path })),
    )
    .finally(() => {
      finished = true;
    });
  const rejected = assert.rejects(done, /blocked/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["a", "b"]);
  assert.equal(finished, false);
  held.resolve();
  await rejected;
  assert.deepEqual(started, ["a", "b"]);
});

test("only a matching worker blocked by a recognized condition rechecks it", () => {
  const prior = {
    stage: "comparison",
    reason: "check-environment",
    condition: "cache",
  };
  assert.deepEqual(recoveryFor("comparison", prior), {
    kind: "recheck",
    condition: "cache",
  });
  for (const change of [
    { stage: "draft" },
    { reason: "exit" },
    { condition: "private" },
  ])
    assert.deepEqual(recoveryFor("comparison", { ...prior, ...change }), {
      kind: "initial",
    });
});

test("reused work is free and final review charges use only readable replies", async () => {
  const reported = { cost_usd: 10, ok: true };
  assert.deepEqual(chargesFor("implement", true, reported, {}), { ok: true });
  assert.deepEqual(
    chargesFor("review", true, reported, { cost_usd: 12 }),
    reported,
  );
  await fc.assert(
    fc.property(
      fc.nat(1000),
      fc.nat(1000),
      fc.nat(1000),
      (previous, calls, saved) => {
        const progress = {
          usage: {
            input_tokens: 0,
            cached_input_tokens: 0,
            output_tokens: previous,
          },
        };
        const measured = {
          usage: {
            input_tokens: 0,
            cached_input_tokens: 0,
            output_tokens: calls,
          },
        };
        const step = chargesFor(
          "implement",
          true,
          { usage: { output_tokens: saved } },
          measured,
        );
        assert.equal(
          totalsAfter(progress, step).total_usage?.output_tokens,
          previous + calls,
        );
        assert.deepEqual(
          totalsAfter(progress, measured),
          totalsAfter(progress, step),
        );
      },
    ),
  );
});

test("timeout reuse requires stable inputs, no pending work and preserved output", async () => {
  const timeout = { timed_out: true, exit_code: null, retry_digest: "digest" };
  const keys = [
    "pending_implementation",
    "pending_turn",
    "pending_reread",
    "test_conflict",
    "trial",
  ];
  assert.equal(retryEligible({}, timeout, true), true);
  for (const key of keys)
    assert.equal(retryEligible({ [key]: {} }, timeout, true), false);
  for (const change of [
    { timed_out: false },
    { exit_code: 1 },
    { retry_digest: "" },
    { changed: true },
  ])
    assert.equal(retryEligible({}, { ...timeout, ...change }, true), false);
  assert.equal(retryEligible({}, timeout, false), false);
  await fc.assert(
    fc.property(
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      (same, before, after) => {
        const snapshot = {
          inputs: "a",
          digest: "before",
          records: {},
          hasOutput: before,
        };
        assert.equal(
          stableSnapshot(
            snapshot,
            {
              ...snapshot,
              inputs: same ? "a" : "b",
              digest: "after",
              hasOutput: after,
            },
            null,
          ),
          same && (!before || after),
        );
      },
    ),
  );
});

test("unfinished work and changed agreements take precedence over interrupted trials", () => {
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
  const trial = { pending: { key: "question" } };
  const plan = (fields: object) =>
    resumePlan({
      launch,
      stored: { implement, agreement_generation: 2, trial, ...fields },
    });
  assert.deepEqual(plan({ pending_implementation: true }), {
    kind: "call",
    action: "implement",
  });
  for (const change of [
    { agreement_generation: 3 },
    { implement: { ...implement, issue_digest: "old" } },
    { verification: {} },
  ])
    assert.deepEqual(plan(change), { kind: "call", action: "reread" });
  const blocked = plan({});
  assert.ok(blocked?.kind === "stop" && blocked.reason === "review-pending");
  assert.deepEqual(plan({ trial: {} }), { kind: "call", action: "repair" });
  assert.equal(plan({ trial: undefined }), null);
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
