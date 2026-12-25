import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertStopped,
  assertSucceeded,
  useLaunchFixture,
} from "./_launch-fixture.ts";
import { question, stageScenario } from "./_verification-no-response.ts";

useLaunchFixture();

const absent = [
  { reason: "exit", turn: { exit: 7 } },
  { reason: "missing-result", turn: { reply: { session_id: "empty" } } },
  { reason: "missing-session", turn: { reply: { result: "{}" } } },
  { reason: "missing-result", turn: { reply: {} } },
  {
    reason: "missing-session",
    turn: { reply: { session_id: "", result: "{}" } },
  },
];

for (const stage of ["correction", "recheck"] as const) {
  const { correcting, before, role, scenario } = stageScenario(stage);
  for (const [i, { reason, turn }] of absent.entries()) {
    test(
      stage + " resumes after " + reason + " " + i,
      { timeout: 60000 },
      () => {
        const { root, roles, start, resume, record, checkTree } = scenario([
          { ...turn, files: { "abandoned.test.ts": "partial" } },
        ]);
        const stop = assertStopped(start(), "verification-technical", "resume");
        assert.deepEqual((stop.next as { args: string[] }).args, [
          "resume",
          root,
        ]);
        assert.ok(String(stop.detail).includes(question.example));
        const { attempt } = JSON.parse(String(stop.detail));
        assert.deepEqual(attempt, {
          stage,
          count: 1,
          dir: attempt.dir,
          reason,
          ...(reason === "exit" ? { code: 7 } : {}),
        });
        assert.equal(
          readFileSync(join(attempt.dir, "abandoned.test.ts"), "utf8"),
          "partial",
        );
        const saved = record();
        assert.deepEqual(saved.stop, {
          reason: stop.reason,
          detail: stop.detail,
          next: stop.next,
        });
        assert.deepEqual(saved.history.attempts, [attempt]);
        assert.deepEqual(roles(), [...before, role]);
        checkTree(false);
        writeFileSync(join(attempt.dir, "known.test.ts"), "late");
        assertSucceeded(resume());
        assert.deepEqual(record().history.attempts, [attempt]);
        assert.deepEqual(roles().slice(0, 5), [
          ...before,
          role,
          role,
          ...(correcting ? ["compare"] : []),
        ]);
        checkTree(true);
      },
    );
  }

  test(
    stage + " preflight preserves the exchange and completed implementation",
    () => {
      const blocked = {
        session_id: "blocked",
        result: '{"preflight":"bun-lint"}',
      };
      const { start, resume, roles, record, checkTree } = scenario([
        { reply: blocked },
      ]);
      const stop = assertStopped(start(), "check-environment", "resume");
      assert.match(String(stop.detail), new RegExp(stage + ".*bun-lint"));
      assert.equal(record().history.attempts, undefined);
      checkTree(false);
      assertSucceeded(resume());
      assert.deepEqual(roles().slice(0, 5), [
        ...before,
        role,
        role,
        ...(correcting ? ["compare"] : []),
      ]);
      checkTree(true);
    },
  );
}
