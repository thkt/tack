import { recordProblem } from "../../../scripts/review/history.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { type Panel } from "../../../scripts/review/findings.ts";
import {
  assertStopped,
  CLEAN,
  rewriteReview,
  run,
  fakeReviewer,
  FINDING,
  lastReview,
  launchFile,
  launchPathOf,
  proofImplemented,
  verifiedWork,
  replayFixture,
  QUOTED,
  review,
  reviewOut,
  runLaunch,
  shaped,
  useLaunchFixture,
  worktreeOf,
  storedLaunch,
  launchRecord,
  type Stored,
} from "../../fixtures/launcher.ts";

import { scenario, panelOf, unresolved, positive } from "./fixture.ts";
useLaunchFixture();

test("a saved panel reconstructs the verdict and requires its original seal on resume", () => {
  const f = scenario({ initial: unresolved });
  const result = reviewOut(f);
  assert.equal(result.verdict, "rejected");
  assert.deepEqual(result.required, []);
  const [raw] = storedLaunch(f).reviews;
  assert.equal(raw.panel.stages.length, 1);
  for (const field of [
    "required",
    "verdict",
    "evidence",
    "pending",
    "rechecks",
    "dependency_links",
  ])
    assert.ok(!(field in raw), field);
  const restored = lastReview(f);
  assert.equal(restored.verdict, "rejected");
  assert.deepEqual(restored.required, []);
  assert.deepEqual(
    (restored.pending as { key: string }[]).map(({ key }) => key),
    ["1-independent-1"],
  );
  rewriteReview(f, 0, (record) => ({ ...record, panel_seal: "0".repeat(64) }));
  assertStopped(runLaunch(f), "review-inconsistent");
});

const verifiedScenario = replayFixture(() => verifiedWork());
for (const stages of [undefined, []]) {
  test(
    "damaged assessment stops recovery and inspection, stages=" +
      JSON.stringify(stages),
    () => {
      const f = verifiedScenario();
      fakeReviewer(f, {
        independent: { reply: shaped("review", [{ ...FINDING, ...QUOTED }]) },
      });
      reviewOut(f);
      const root = worktreeOf(f);
      assert.equal(recordProblem(root, launchRecord(root)), null);
      rewriteReview(f, -1, (record) => ({
        ...record,
        panel: { ...(record.panel as Panel), stages },
      }));
      const before = launchFile(f);
      const problem = recordProblem(root, launchRecord(root));
      assert.equal(problem?.reason, "review-inconsistent");
      assert.match(problem.detail, /reconstruct/);
      for (const args of [["--inspect", "local"], []]) {
        const result = run(f, ["resume", root, ...args]);
        const stop = assertStopped(result, "review-inconsistent");
        assert.match(String(stop.detail), /Missing assessment cases.*1/);
        assert.equal(launchFile(f), before);
      }
    },
  );
}

test("an empty accepted review remains bound to both versions and the independent reply", () => {
  const f = proofImplemented();
  fakeReviewer(f, CLEAN);
  assert.equal(reviewOut(f).verdict, "accepted");
  const root = worktreeOf(f);
  assert.equal(storedLaunch(f).reviews[0].verdict, undefined);
  const original = launchRecord(root) as Stored;
  assert.equal(recordProblem(root, original), null);
  for (const field of ["base", "tree", "independent"]) {
    const stored = structuredClone(original);
    const last = stored.reviews.at(-1)!;
    if (field === "base") stored.base = "b".repeat(40);
    else if (field === "tree") last.tree = "c".repeat(40);
    else (last[field] as Record<string, unknown>).verified = "different";
    assert.equal(
      recordProblem(root, stored)?.reason,
      "review-inconsistent",
      field,
    );
  }
});

for (const phase of ["initial", "verification"])
  test("restart evaluation after an interrupted " + phase, () => {
    const initial = phase === "initial" ? {} : { correction: positive };
    const f = scenario({
      initial,
      [phase]: "failed",
    });
    const path = join(dirname(launchPathOf(f)), "evaluation.json");
    const { detail } = assertStopped(review(f), "review-failed");
    assert.match(String(detail), /claude -p exited 3/);
    assert.equal(existsSync(path), false);
    assert.doesNotMatch(launchFile(f), /private rationale/);
    const calls = readFileSync(join(f.logs, "calls"), "utf8");
    writeFileSync(path, "obsolete");
    writeFileSync(
      join(f.logs, "assessment.json"),
      JSON.stringify({
        initial,
        [phase]: { verification: "fresh assessment" },
      }),
    );
    reviewOut(f);
    assert.deepEqual(
      readFileSync(join(f.logs, "calls"), "utf8")
        .slice(calls.length)
        .trim()
        .split("\n")
        .sort(),
      ["independent"],
    );
    assert.equal(
      panelOf(f).stages.at(-1)?.evaluations[0].verification,
      "fresh assessment",
    );
    assert.equal(readFileSync(path, "utf8"), "obsolete");
  });
