import { draft } from "./fixtures/replies.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  assertStopped,
  fixture,
  replayFixture,
  fakeRounds,
  IMPLEMENTED,
  implementAt,
  prepareVerification,
  worktreeOf,
  launchRecord,
  useLaunchFixture,
} from "../fixtures/launcher.ts";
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
      implement: [IMPLEMENTED],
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
