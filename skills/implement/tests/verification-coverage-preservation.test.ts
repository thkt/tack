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
} from "./_launch-fixture.ts";
useLaunchFixture();
test("coverage-only correction cannot discard the existing independent case", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const draft = (id: string, name: string) => ({
    files: {
      "boundary.test.ts": `import test from 'node:test'; import assert from 'node:assert/strict'; test('${name}',()=>assert.equal(${name},${name}));`,
    },
    reply: {
      session_id: id,
      result: JSON.stringify({ expected: "both boundaries", findings: [] }),
    },
  });
  const compare = (id: string, findings: unknown[]) => ({
    reply: {
      session_id: id,
      result: JSON.stringify({ reason: "boundary checks", findings }),
    },
  });
  const coverage = {
    kind: "coverage",
    clause: "both boundaries",
    example: "zero checked but ten missing",
    reason: "zero is valid",
    remaining: "add ten",
    paths: ["boundary.test.ts"],
  };
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    implement: [IMPLEMENTED],
    verify: [draft("v", "0"), draft("v2", "10")],
    compare: [compare("c", [coverage]), compare("c2", [])],
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  run(f, (plan.next as { args: string[] }).args);
  const state =
    require("./_launch-fixture.ts") as typeof import("./_launch-fixture.ts");
  const root = state.worktreeOf(f);
  const verification = state.launchRecord(root).verification as {
    stop: { reason: string; detail: string };
    patch?: string;
  };
  assert.equal(verification.stop.reason, "verification-failed");
  assert.match(verification.stop.detail, /append independent cases/);
  assert.ok(!verification.patch);
  assert.ok(
    !roundCalls(f).some((call) =>
      ["self", "independent", "continue"].includes(call.role),
    ),
  );
});
