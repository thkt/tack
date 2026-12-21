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
  assertStopped,
  run,
  worktreeOf,
  roundCalls,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("a question from a rejected comparison must be assessed before integration", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const question = {
    kind: "question",
    clause: "V1",
    example: "save versus reject require",
    reason: "both readings remain",
    remaining: "ask the user",
  };
  const compare = (
    session_id: string,
    reason: string,
    findings: unknown[],
  ) => ({
    reply: { session_id, result: JSON.stringify({ reason, findings }) },
  });
  fakeRounds(f, {
    compare: [
      compare("c1", "", [question]),
      compare("c2", "known case matches", []),
    ],
    implement: [IMPLEMENTED],
    ...CLEAN_REVIEWS,
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertStopped(
    run(f, (plan.next as { args: string[] }).args),
    "verification-conflict",
  );
  run(f, ["resume", worktreeOf(f)]);
  const state =
    require("./_launch-fixture.ts") as typeof import("./_launch-fixture.ts");
  const root = state.worktreeOf(f);
  const verification = state.launchRecord(root).verification as {
    stop: { reason: string; detail: string };
    patch?: string;
  };
  assert.equal(verification.stop.reason, "verification-technical");
  assert.match(verification.stop.detail, /save versus reject require/);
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
