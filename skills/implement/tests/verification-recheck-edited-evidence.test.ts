import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  assertSucceeded,
  run,
  useLaunchFixture,
  worktreeOf,
  launchRecord,
} from "./_launch-fixture.ts";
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
  const draft = (session_id: string) => ({
    session_id,
    result: JSON.stringify({ expected: "known case", findings: [] }),
  });
  const compare = (session_id: string, findings: unknown[]) => ({
    session_id,
    result: JSON.stringify({ reason: "checked V1", findings }),
  });
  fakeRounds(f, {
    verify: [
      { files: { "known.test.ts": "known" }, reply: draft("v") },
      { reply: draft("v2") },
    ],
    compare: [
      { reply: compare("c", [finding("summary", "summary omitted")]) },
      {
        files: { "known.test.ts": "edited" },
        reply: compare("c2", [
          finding("question", "save versus reject V1"),
          finding("technical", "missing V7 mapping"),
        ]),
      },
    ],
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  const first = run(f, (plan.next as { args: string[] }).args);
  const root = worktreeOf(f);
  const again = run(f, ["resume", root]);
  for (const result of [first, again]) {
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /save versus reject V1/);
    assert.match(result.stdout, /missing V7 mapping/);
  }
  assert.match(
    JSON.stringify(launchRecord(root).verification),
    /save versus reject V1/,
  );
});
