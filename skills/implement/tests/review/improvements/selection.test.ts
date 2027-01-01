import { treeHash } from "../../../../_lib/gate.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertStopped,
  assertSucceeded,
  callCount,
  CLEAN,
  decideFinding,
  fakeRepairer,
  fakeReviewer,
  git,
  lastReview,
  repair,
  run,
  REPAIR_REPLY,
  reviewOut,
  runLaunch,
  shaped,
  useLaunchFixture,
  worktreeOf,
} from "../../fixtures/launcher.ts";
import { logLines } from "../../fixtures/command.ts";
import { publishable } from "../../fixtures/publish.ts";

import {
  signature,
  fixed,
  broken,
  improvement,
  regression,
  pending,
  assumption,
  start,
  dispatch,
  settled,
} from "./fixture.ts";
useLaunchFixture();

for (const findings of [
  [],
  [assumption],
  [improvement],
  [
    {
      ...improvement,
      locations: ["other.ts:3"],
      condition: "duplicate guard in untouched other.ts",
    },
  ],
]) {
  test(
    "no extra turn for " + (findings[0]?.condition ?? "a clean review"),
    () => {
      const f = start(findings);
      settled(f);
      assert.equal(callCount(f, "repair"), 0);
    },
  );
}

for (const waiting of [false, true]) {
  test(
    "mandatory repair excludes optional work while pending = " + waiting,
    () => {
      const f = start(
        waiting ? [regression, pending, improvement, assumption] : [regression],
        broken,
      );
      assert.deepEqual(
        lastReview(f).required.map((item) => item.key),
        ["1-independent-1"],
      );
      const prompt = dispatch(f, fixed);
      assert.ok(prompt.includes(regression.condition));
      for (const other of [pending, improvement, assumption])
        assert.ok(!prompt.includes(other.action));
      fakeReviewer(f, CLEAN);
      reviewOut(f);
      if (!waiting) return settled(f);
      assertStopped(runLaunch(f), "review-pending");
      assertStopped(publishable(f), "review-pending");
      assert.equal(callCount(f, "repair"), 1);
    },
  );
}

test("answering a pending question leaves optional work advisory", () => {
  const f = start([pending, improvement]);
  const calls = logLines(f, "calls");
  fakeRepairer(f, REPAIR_REPLY);
  assertStopped(runLaunch(f), "review-pending");
  assert.equal(callCount(f, "repair"), 0);
  assert.deepEqual(logLines(f, "calls"), calls);
  assert.equal(lastReview(f).verdict, "rejected");
  assertStopped(publishable(f), "review-pending");
  assertSucceeded(
    decideFinding(
      f,
      "1-independent-1",
      "waive",
      "only finite integers are covered",
    ),
  );
  fakeReviewer(f, {
    independent: { reply: shaped("fresh", [pending, improvement]) },
  });
  reviewOut(f);
  settled(f);
  assert.equal(callCount(f, "repair"), 0);
});

test("a mandatory change removing the duplicate leaves no stale improvement after the answer", () => {
  const negative = "  if (n < 0) return Math.abs(n) * 2;";
  const duplicate = {
    ...improvement,
    condition: "Two consecutive negative guards",
    problem:
      "Only the first negative guard can return, with no intervening writes.",
    action: "Drop the second guard alone to preserve all current results.",
  };
  const f = start(
    [{ ...regression, locations: ["calc.ts:2"] }, pending, duplicate],
    [signature, negative, negative, "  return n * 2;", "}"].join("\n"),
  );
  const prompt = dispatch(f, [signature, "  return n * 2;", "}"].join("\n"));
  assert.ok(!prompt.includes(duplicate.action));
  assert.ok(!prompt.includes(improvement.action));
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  assertStopped(runLaunch(f), "review-pending");
  assertSucceeded(
    decideFinding(
      f,
      "1-independent-2",
      "waive",
      "only finite integers are covered",
    ),
  );
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  settled(f);
  assert.equal(callCount(f, "repair"), 1);
});

test("optional findings remain visible without editing or blocking publication", () => {
  const f = start([improvement]);
  const root = worktreeOf(f);
  const before = treeHash(root);
  assertStopped(repair(f), "nothing-to-repair");
  settled(f);
  assertSucceeded(publishable(f));
  assert.equal(git(root, "rev-parse", "HEAD^{tree}"), before);
  assert.equal(readFileSync(join(root, "calc.ts"), "utf8"), fixed + "\n");
  assert.equal(callCount(f, "repair"), 0);
  const inspection = assertSucceeded(
    run(f, ["resume", root, "--inspect", "local"]),
  );
  const summary = inspection.summary as {
    unresolved: Record<string, unknown>[];
  };
  assert.ok(
    summary.unresolved.some(
      (item) =>
        item.problem === improvement.problem &&
        item.action === improvement.action,
    ),
  );
  assert.equal(Object.hasOwn(inspection, "local_report"), false);
});
