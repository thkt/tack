import assert from "node:assert/strict";
import test from "node:test";
import { assessments } from "./_replies.ts";
import {
  assertStopped,
  assertSucceeded,
  sampleTest,
  useLaunchFixture,
  type Turn,
} from "../fixtures/_launch-fixture.ts";
import {
  question,
  gap,
  original,
  draft,
  comparison,
  correction,
  recheck,
  setup,
  stageScenario,
} from "./_no-response.ts";

useLaunchFixture();

for (const stage of ["correction", "recheck"] as const) {
  const { correcting, before, role, scenario } = stageScenario(stage);
  const valid = correcting ? correction : recheck;
  for (const [fault, turn] of Object.entries<Turn>({
    ...(correcting && {
      preflight: { reply: { ...valid, result: '{"preflight":"bun-lint"}' } },
    }),
    malformed: { reply: { ...valid, result: "{" } },
    incomplete: { reply: { ...valid, result: "{}" } },
    reused: { reply: { ...valid, session_id: "v" } },
    rewrite: {
      reply: valid,
      files: { "known.test.ts": sampleTest("rewritten") },
    },
    scope: { reply: valid, files: { "source.ts": "out of scope" } },
  })) {
    test(stage + " consumes a returned response with " + fault, () => {
      const { start, resume, roles, checkTree } = scenario([turn]);
      assert.equal(start().status, 1);
      assert.deepEqual(roles(), [...before, role]);
      assert.equal(resume().status, 1);
      assert.deepEqual(roles(), [...before, role]);
      checkTree(false);
    });
  }
}

test(
  "both stages preserve failures in order and restart their own count",
  { timeout: 60000 },
  () => {
    const { root, roles, start, resume, record, checkTree } = setup(
      [
        { files: original, reply: draft },
        { exit: 1 },
        { exit: 2 },
        { reply: correction },
      ],
      [{ reply: comparison }, { exit: 3 }, { reply: recheck }],
    );
    const attempts = [];
    for (const [i, role] of ["verify", "verify", "compare"].entries()) {
      const stop = assertStopped(
        i ? resume() : start(),
        "verification-technical",
        "resume",
      );
      assert.deepEqual((stop.next as { args: string[] }).args, [
        "resume",
        root,
      ]);
      const { attempt } = JSON.parse(String(stop.detail));
      attempts.push({
        stage: role === "verify" ? "correction" : "recheck",
        count: i === 2 ? 1 : i + 1,
        dir: attempt.dir,
        reason: "exit",
        code: i + 1,
      });
      assert.deepEqual(attempt, attempts.at(-1));
      assert.deepEqual(record().history.attempts, attempts);
      assert.deepEqual(
        roles(),
        ["verify", "compare", "verify", "verify", "verify", "compare"].slice(
          0,
          [3, 4, 6][i],
        ),
      );
      checkTree(false);
    }
    assertSucceeded(resume());
    assert.deepEqual(record().history.attempts, attempts);
    checkTree(true);
  },
);

test("a restored baseline cannot reopen a submitted recheck or clear unresolved evidence", () => {
  const blocked = { session_id: "blocked", result: '{"preflight":"baseline"}' };
  const remaining = [
    question,
    gap,
    { ...question, kind: "technical", example: "assertion failed" },
  ];
  const final = {
    ...recheck,
    result: JSON.stringify({
      reason: "still open",
      findings: remaining,
      assessments: assessments(2, 2),
    }),
  };
  const { start, resume, roles } = setup(
    [{ files: original, reply: draft }, { reply: correction }],
    [{ reply: comparison }, { reply: blocked }, { reply: final }],
  );
  assertStopped(start(), "check-environment", "resume");
  const stop = assertStopped(resume(), "verification-conflict", "ask");
  assert.deepEqual(JSON.parse(String(stop.detail)).pending, remaining);
  const completed = roles();
  assertStopped(resume(), "verification-conflict", "ask");
  assert.deepEqual(roles(), completed);
});
