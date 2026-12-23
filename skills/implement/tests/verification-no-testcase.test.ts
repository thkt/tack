import test from "node:test";
import assert from "node:assert/strict";
import {
  editId,
  fixture,
  fakeRounds,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  implementAt,
  prepareVerification,
  roundCalls,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("a skipped corrected test is not evidence of a rerun", () => {
  const f = fixture();
  const draft = (id: string, text: string) => ({
    files: { "boundary.test.ts": text },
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
        id: editId("boundary.test.ts", "wrong"),
      },
    ],
    clause: "allow ten",
    example: "ten",
    reason: "wrong expectation",
    remaining: "fix",
    paths: ["boundary.test.ts"],
  };
  prepareVerification(f);
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    verify: [
      draft("v", "wrong"),
      draft(
        "v2",
        `import test from 'node:test'; test('ten',{skip:true},()=>{});`,
      ),
    ],
    compare: [compare("c", [problem]), compare("c2", [])],
    implement: [IMPLEMENTED],
  });
  implementAt(f);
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
  assert.ok(
    !roundCalls(f).some((call) =>
      ["self", "independent", "continue"].includes(call.role),
    ),
  );
});
