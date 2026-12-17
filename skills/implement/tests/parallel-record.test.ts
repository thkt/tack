import assert from "node:assert/strict";
import test from "node:test";
import { invalidateWork } from "../scripts/launch-state.ts";
import { assertStopped, assertSucceeded, fakeGh, fakeRounds, fixture, IMPLEMENTED, ISSUE_REPLY, launchRecord, run, useLaunchFixture, worktreeOf } from "./_launch-fixture.ts";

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
