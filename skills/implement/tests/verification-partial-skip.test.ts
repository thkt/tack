import test from "node:test";
import assert from "node:assert/strict";
import {
  editId,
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
    reply: {
      session_id: id,
      result: JSON.stringify({ expected: "allow ten", findings: [] }),
    },
  });
  const compare = (id: string, findings: unknown[]) => ({
    reply: {
      session_id: id,
      result: JSON.stringify({ reason: "checked boundary", findings }),
    },
  });
  const problem = {
    kind: "test",
    targets: [
      {
        path: "boundary.test.ts",
        name: "ten",
        id: editId(
          "boundary.test.ts",
          draft("v", false).files["boundary.test.ts"],
          "assert.equal(10===10,false)",
        ),
      },
    ],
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
    history: {
      execution: { files: { cases: { name: string; skipped: boolean }[] }[] };
    };
  };
  assert.equal(verification.stop.reason, "verification-technical");
  assert.match(verification.stop.detail, /ten/);
  assert.ok(!verification.patch);
  const cases = verification.history.execution.files.flatMap(
    (file) => file.cases,
  );
  assert.ok(cases.some((item) => item.name === "ten" && item.skipped));
  assert.ok(cases.some((item) => item.name === "unrelated" && !item.skipped));
  assert.ok(
    !roundCalls(f).some((call) =>
      ["self", "independent", "continue"].includes(call.role),
    ),
  );
});
