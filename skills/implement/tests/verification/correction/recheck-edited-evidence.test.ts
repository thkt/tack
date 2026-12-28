import { draft, comparisonWithReason } from "../_replies.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  assertStopped,
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  run,
  useLaunchFixture,
  startIssue,
  worktreeOf,
  launchRecord,
} from "../../fixtures/_launch-fixture.ts";
useLaunchFixture();
test("an edited recheck keeps its newly reported unresolved evidence", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const finding = (kind: string, example: string) => ({
    kind,
    clause: "V1",
    example,
    reason: "evidence",
    remaining: "resolve this condition",
  });
  const findings = [
    finding("question", "save versus reject V1"),
    finding("technical", "missing V7 mapping"),
  ];
  fakeRounds(f, {
    verify: [
      { files: { "known.test.ts": "known" }, reply: draft("v", "known case") },
      { reply: draft("v2", "known case") },
    ],
    compare: [
      comparisonWithReason("c", "checked V1", [
        finding("summary", "summary omitted"),
      ]),
      {
        files: { "known.test.ts": "edited" },
        ...comparisonWithReason("c2", "checked V1", findings),
      },
    ],
  });
  const root = worktreeOf(f);
  for (const attempt of [() => startIssue(f), () => run(f, ["resume", root])]) {
    const stop = assertStopped(attempt(), "verification-conflict", "ask");
    for (const item of findings)
      assert.ok(String(stop.detail).includes(item.example), item.example);
    assert.partialDeepStrictEqual(launchRecord(root).verification, {
      history: { failure: { rejected: { findings } } },
    });
  }
});
