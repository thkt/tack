import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  assertSucceeded,
  run,
  roundCalls,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("structured pre-test doubts reach comparison when no outcome is settled", () => {
  const f = fixture();
  fakeGh(f, {
    ...ISSUE_REPLY,
    body: "## 範囲\n\n- 入力7を受理する。同順位で入力7を拒否する。",
  });
  const question = {
    kind: "question",
    clause: "入力7を受理する。同順位で入力7を拒否する。",
    example: "入力7で受理または拒否",
    reason: "同順位の規則が矛盾する",
    remaining: "人に確認する",
  };
  fakeRounds(f, {
    verify: [
      {
        reply: {
          session_id: "v",
          result: JSON.stringify({ expected: "", findings: [question] }),
        },
      },
    ],
    compare: [{ exit: 1 }],
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  run(f, (plan.next as { args: string[] }).args);
  assert.ok(roundCalls(f).some((x) => x.role === "compare"));
});
