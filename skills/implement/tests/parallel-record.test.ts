/// <reference types="node" />
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { invalidateWork } from "../scripts/launch-state.ts";
import { CLEAN_REVIEWS, commitToBase, git, rewriteLaunch, roundCalls, sampleTest, assertStopped, assertSucceeded, fakeGh, fakeRounds, fixture, IMPLEMENTED, ISSUE_REPLY, launchRecord, run, useLaunchFixture, worktreeOf } from "./_launch-fixture.ts";

useLaunchFixture();

for (const reason of ["agreement", "base"] as const) {
  test(`archive links the exact superseded work to the ${reason} change`, () => {
    const implement = { tree: "previous tree", session_id: "first" };
    const verification = { base: "old", dir: "previous tests" };
    const record = invalidateWork({ base: "new", agreement_generation: 2, implement, verification }, reason, {});
    assert.deepEqual(record.invalidated_work, [{
      reason, base: "old", issue_digest: undefined, agreement_generation: 2, implement, verification, integration: undefined,
    }]);
  });
}

test("a verification stop preserves the saved implementation before any retry", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { implement: [IMPLEMENTED], verify: [{ exit: 1 }] });
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  assertStopped(run(f, (plan.next as { args: string[] }).args), "verification-failed");
  const saved = launchRecord(worktreeOf(f));
  assert.equal((saved.implement as {session_id: string}).session_id, "s-1");
  assert.ok((saved.implement as {tree: string}).tree);
  assert.ok(saved.verification);
});

for (const mode of ["agreement", "base", "unchanged", "no edit", "interrupted again", "peer", "base with peer"]) {
  test(`resume after interrupted implementation with ${mode}`, { timeout: 60000 }, () => {
    const f = fixture();
    fakeGh(f, ISSUE_REPLY);
    const again = mode === "interrupted again";
    const moved = mode.startsWith("base");
    const changed = mode !== "unchanged";
    fakeRounds(f, {
      ...CLEAN_REVIEWS,
      compare: ["first", "second"].map(session_id => ({ reply: { session_id, result: JSON.stringify({ reason: "ok", findings: [] }) } })),
      verify: ["old", "new"].map(session_id => ({
        files: { "ok.test.ts": sampleTest(session_id) },
        reply: { session_id, result: JSON.stringify({ expected: "ok", findings: [] }) },
      })),
      implement: [{ exit: 1, change: mode !== "no edit" }, ...(again ? [{ exit: 1, change: true }] : []), IMPLEMENTED],
    });
    const start = () => {
      const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
      return run(f, (plan.next as { args: string[] }).args);
    };
    assertStopped(start(), "child-failed");
    const root = worktreeOf(f);
    const saved = launchRecord(root);
    const file = join(root, "CHANGE.md");
    const resume = () => run(f, ["resume", root]);
    const roles = () => roundCalls(f).map(call => call.role);
    if (mode !== "no edit") assert.equal(readFileSync(file, "utf8"), "implement 0\n");
    if (moved) {
      commitToBase(f, { "edition.txt": "updated" });
      const base = git(f.repo, "rev-parse", "HEAD");
      git(root, "merge", "--ff-only", base);
      rewriteLaunch(f, record => ({ ...record, base }));
    } else if (changed) fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " new" });
    if (mode.includes("peer")) writeFileSync(file, "peer edit\n");
    const result = changed ? start() : resume();
    if (changed) {
      const history = launchRecord(root).invalidated_work as Record<string, unknown>[];
      assert.ok(history.some(entry => entry.reason === (moved ? "base" : "agreement") &&
        JSON.stringify(entry.implement) === JSON.stringify(saved.implement) &&
        JSON.stringify(entry.verification) === JSON.stringify(saved.verification)));
    }
    if (mode.includes("peer")) {
      for (const stop of [result, resume()]) assert.match(String(assertStopped(stop, "verification-failed").detail), /Cannot restore implementation/);
      assert.equal(readFileSync(file, "utf8"), "peer edit\n");
      assert.ok(!roles().some(role => ["self", "independent"].includes(role)));
      writeFileSync(file, "implement 0\n");
      assertSucceeded(resume());
      assert.equal(roles().filter(role => role === "implement").length, 2);
    } else if (again) {
      assertStopped(result, "child-failed");
      assert.equal(readFileSync(file, "utf8"), "implement 1\n");
      assertSucceeded(resume());
    } else assertSucceeded(result);
    assert.equal(readFileSync(file, "utf8"), again ? "implement 1\nimplement 2\n" : changed ? "implement 1\n" : "implement 0\nimplement 1\n");
    if (moved) assert.equal(readFileSync(join(root, "edition.txt"), "utf8"), "updated");
    assert.equal(readFileSync(join(root, "ok.test.ts"), "utf8"), sampleTest(changed ? "new" : "old"));
    for (const role of ["verify", "compare"]) assert.equal(roles().filter(r => r === role).length, changed ? 2 : 1);
    assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  });
}
