import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  assertSucceeded,
  run,
  roundCalls,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("a successful retry cannot silently discard unresolved evidence from the first comparison", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const q = {
    kind: "question",
    clause: "V1",
    example: "save or reject require",
    reason: "two readings remain",
    remaining: "ask the user",
  };
  const cmp = (session_id: string, reason: string, findings: unknown[]) => ({
    reply: { session_id, result: JSON.stringify({ reason, findings }) },
  });
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    implement: [IMPLEMENTED],
    compare: [cmp("bad", "", [q]), cmp("retry", "checked the known case", [])],
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assert.notEqual(run(f, (plan.next as { args: string[] }).args).status, 0);
  run(f, ["resume", worktreeOf(f)]);
  const state =
    require("./_launch-fixture.ts") as typeof import("./_launch-fixture.ts");
  const root = state.worktreeOf(f);
  const verification = state.launchRecord(root).verification as {
    stop: { reason: string; detail: string };
    patch?: string;
  };
  assert.equal(verification.stop.reason, "verification-technical");
  assert.match(verification.stop.detail, /save or reject require/);
  assert.ok(!verification.patch);
  assert.equal(
    roundCalls(f).filter((call) => call.role === "compare").length,
    2,
  );
  assert.ok(
    !roundCalls(f).some((call) =>
      ["self", "independent", "continue"].includes(call.role),
    ),
  );
});
