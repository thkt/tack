import { draft, comparisonWithReason } from "./_replies.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  assertStopped,
  fixture,
  replayFixture,
  fakeRounds,
  implementAt,
  prepareVerification,
  worktreeOf,
  launchRecord,
  useLaunchFixture,
} from "../fixtures/_launch-fixture.ts";
useLaunchFixture();
const prepared = replayFixture(() => prepareVerification(fixture()));
const question = (example: string, reason: string) => ({
  kind: "question",
  clause: "V1",
  example,
  reason,
  remaining: "ask the user",
});
for (const { name, findings, malformed } of [
  {
    name: "a malformed sibling finding does not erase an initial pre-test question",
    findings: [question("save or reject require", "two readings remain")],
    malformed: { kind: "technical" },
  },
  {
    name: "invalid initial draft retains independently readable outstanding items",
    findings: [
      question("save versus reject require", "both readings remain"),
      {
        kind: "technical",
        clause: "V7",
        example: "mapping unavailable",
        reason: "missing table",
        remaining: "recover the table",
      },
    ],
    malformed: { kind: "invalid" },
  },
]) {
  test(name, () => {
    const f = prepared();
    fakeRounds(f, {
      verify: [
        {
          files: { "known.test.ts": "known" },
          reply: draft("v", "known", [...findings, malformed]),
        },
      ],
    });
    const stop = assertStopped(implementAt(f), "verification-conflict", "ask");
    assert.partialDeepStrictEqual(launchRecord(worktreeOf(f)).verification, {
      rejectedDrafts: [{ findings }],
    });
    for (const item of findings)
      assert.ok(String(stop.detail).includes(item.example), item.example);
  });
}
test("an invalid case map does not erase an independently valid question", () => {
  const f = prepared();
  const q = question("save or reject require", "two readings remain");
  const issue = {
    kind: "summary",
    clause: "ten",
    example: "ten",
    reason: "summary incomplete",
    remaining: "clarify",
  };
  fakeRounds(f, {
    verify: [
      { files: { "known.test.ts": "known" }, reply: draft("v", "known") },
      {
        reply: {
          session_id: "v2",
          result: JSON.stringify({
            expected: "clarified",
            findings: [q],
            correctedCases: { "known.test.ts": [] },
          }),
        },
      },
    ],
    compare: [comparisonWithReason("c", "incomplete", [issue])],
  });
  const stop = assertStopped(implementAt(f), "verification-conflict", "ask");
  assert.match(String(stop.detail), /save or reject require/);
  assert.partialDeepStrictEqual(launchRecord(worktreeOf(f)).verification, {
    history: { failure: { rejected: { findings: [q] } } },
  });
});
