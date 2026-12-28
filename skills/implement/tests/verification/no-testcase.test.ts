import { pendingVerification } from "../../scripts/verification/verify.ts";
import { draft, comparisonWithReason } from "./_replies.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  editId,
  fixture,
  worktreeOf,
  launchRecord,
  fakeRounds,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  assertStopped,
  implementAt,
  prepareVerification,
  roundCalls,
  useLaunchFixture,
} from "../fixtures/_launch-fixture.ts";
useLaunchFixture();
const withUnrelated = (value: boolean) =>
  `import test from 'node:test';import assert from 'node:assert/strict';test('unrelated',()=>assert.equal(1,1));test('ten',{skip:true},()=>assert.equal(10===10,${value}));`;
for (const { name, original, corrected, fragment, expectedCases } of [
  {
    name: "a skipped corrected test is not evidence of a rerun",
    original: "wrong",
    corrected: `import test from 'node:test'; test('ten',{skip:true},()=>{});`,
    expectedCases: [{ name: "ten", skipped: true }],
  },
  {
    name: "a passing unrelated case cannot establish execution of a skipped correction",
    original: withUnrelated(false),
    corrected: withUnrelated(true),
    fragment: "assert.equal(10===10,false)",
    expectedCases: [
      { name: "ten", skipped: true },
      { name: "unrelated", skipped: false },
    ],
  },
]) {
  test(name, () => {
    const f = fixture();
    const problem = {
      kind: "test",
      targets: [
        {
          path: "boundary.test.ts",
          name: "ten",
          id: editId("boundary.test.ts", original, fragment),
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
        {
          files: { "boundary.test.ts": original },
          reply: draft("v", "allow ten"),
        },
        {
          reply: draft("v2", "allow ten", [], {
            "boundary.test.ts": {
              replace: [
                fragment ? fragment.replace("false", "true") : corrected,
              ],
            },
          }),
        },
      ],
      compare: [
        comparisonWithReason("c", "checked boundary", [problem]),
        comparisonWithReason("c2", "checked boundary"),
      ],
      implement: [IMPLEMENTED],
    });
    assertStopped(implementAt(f), "verification-technical");
    const verification = launchRecord(worktreeOf(f)).verification as {
      stop: { reason: string; detail: string };
      history: {
        execution: { files: { cases: { name: string; skipped: boolean }[] }[] };
      };
    };
    assert.equal(verification.stop.reason, "verification-technical");
    assert.match(verification.stop.detail, /ten/);
    assert.ok(pendingVerification(launchRecord(worktreeOf(f))));
    const cases = verification.history.execution.files.flatMap(
      (file) => file.cases,
    );
    for (const expected of expectedCases)
      assert.partialDeepStrictEqual(cases, [expected]);
    assert.ok(
      !roundCalls(f).some((call) =>
        ["self", "independent", "continue"].includes(call.role),
      ),
    );
  });
}
