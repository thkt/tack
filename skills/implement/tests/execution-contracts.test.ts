import assert from "node:assert/strict";
import test from "node:test";
import * as fc from "fast-check";
import { runFiles } from "../scripts/test-pool.ts";
import { chargesFor, totalsAfter } from "../scripts/usage.ts";
import { recoveryFor } from "../scripts/preflight.ts";
import {
  mappingInput,
  mappingRuns,
  restoreMapping,
} from "../scripts/integration.ts";
import { retryEligible, stableSnapshot } from "../scripts/retry.ts";

test("a blocked worker stops admission and waits for the outstanding report", async () => {
  const held = Promise.withResolvers<void>();
  const started: string[] = [];
  let closed = false;
  const result = runFiles(["a", "b", "c"], 2, async (path) => {
    started.push(path);
    if (path === "a") return "cannot run";
    await held.promise;
    return { code: 0 };
  }).finally(() => {
    closed = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, false);
  held.resolve();
  assert.equal(await result, "cannot run");
  assert.deepEqual(started, ["a", "b"]);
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
        assert.deepEqual(
          restoreMapping(JSON.parse(JSON.stringify(mappingInput(summary)))),
          summary,
        );
      },
    ),
  );
  assert.throws(
    () => restoreMapping({ independent: [], implementation: [0], joined: [] }),
    /reference/,
  );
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
