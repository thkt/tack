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
test("a passing unrelated case cannot establish execution of a skipped correction", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const draft = (id: string, value: boolean) => ({
    files: {
      "boundary.test.ts": `import test from 'node:test';import assert from 'node:assert/strict';test('unrelated',()=>assert.equal(1,1));test('ten',{skip:true},()=>assert.equal(10===10,${value}));`,
    },
    reply: { session_id: id, result: JSON.stringify({ expected: "allow ten", findings: [] }) },
  });
  const compare = (id: string, findings: unknown[]) => ({
    reply: { session_id: id, result: JSON.stringify({ reason: "checked boundary", findings }) },
  });
  const problem = {
    kind: "test", targets: [{path:"boundary.test.ts", name:"ten", source:"10===10,false"}],
    clause: "allow ten",
    example: "ten",
    reason: "wrong expectation",
    remaining: "fix",
    paths: ["boundary.test.ts"],
  };
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    verify: [draft("v", false), draft("v2", true)],
    compare: [compare("c", [problem]), compare("c2", [])],
    implement: [IMPLEMENTED],
  });
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  run(f, (plan.next as { args: string[] }).args);
  assert.equal(
    roundCalls(f).some((x) => x.role === "implement"),
    false,
  );
});
