import assert from "node:assert/strict";
import test from "node:test";
import { preparedAt } from "../../scripts/launch-state.ts";
import { joinTests } from "../../scripts/verification/independent.ts";
import {
  assertStopped,
  assertSucceeded,
  rewriteLaunch,
  useLaunchFixture,
  roundWorker,
  assertNoReview,
} from "../fixtures/_launch-fixture.ts";
import { setup } from "./_verification.ts";
useLaunchFixture();
test("a verification patch without history cannot authorize integration", () => {
  const { f, start, resume, worktree } = setup({});
  assertSucceeded(start());
  rewriteLaunch(f, (stored) => {
    const { history, ...verification } = stored.verification as Record<
      string,
      unknown
    >;
    assert.ok(history);
    return { ...stored, verification };
  });
  const problem = joinTests(preparedAt(worktree)!, "worker");
  assert.ok("reason" in problem);
  assert.equal(problem.reason, "verification-failed");
  assert.match(problem.detail, /Frozen draft required before integration/);
  const stop = assertStopped(resume(), "verification-failed");
  assert.match(String(stop.detail), /Missing verification history/);
});

for (const session of ["s-1", "verifier"])
  test("audit cannot reuse " + session, () => {
    const { f, start, roles } = setup({});
    roundWorker(f, {
      mapping:
        'process.stdout.write(JSON.stringify({type:"result",session_id:"' +
        session +
        '",result:"{}"}));process.exit(0);',
    });
    const result = assertStopped(start(), "verification-failed");
    assert.match(String(result.detail), /Independent audit required/);
    assertNoReview(roles());
  });
for (const kind of ["technical", "question", "change"]) {
  test("preserve unresolved " + kind + " without automatic correction", () => {
    const blocker = {
      kind,
      clause: "limit",
      example: "ten",
      reason: "uncertain",
      remaining: "confirm",
    };
    const { start, resume, roles, worktree } = setup({
      verify: [
        {
          reply: {
            session_id: "verifier",
            result: JSON.stringify({
              expected: "pending",
              findings: [blocker],
            }),
          },
        },
      ],
    });
    for (const attempt of [start, resume]) {
      const result = assertStopped(
        attempt(),
        kind === "technical"
          ? "verification-technical"
          : "verification-conflict",
      );
      assert.match(String(result.detail), /confirm/);
    }
    assert.ok(preparedAt(worktree)?.stored.verification);
    assert.equal(roles().filter((role) => role === "verify").length, 1);
    assertNoReview(roles());
  });
}

test("a legacy draft cannot authorize integration without frozen conditions", () => {
  const { start, roles } = setup({
    verify: [
      {
        files: {
          "old.test.ts":
            'import { test } from "bun:test"; test("old", () => {});',
        },
        reply: {
          session_id: "verifier",
          result: JSON.stringify({ expected: "old", findings: [] }),
        },
      },
    ],
  });
  const stopped = assertStopped(start(), "verification-failed");
  assert.match(
    String(stopped.detail),
    /Missing test patch, conditions or expected results/,
  );
  assertNoReview(roles());
});

test("an unrecognized objection cannot silently authorize a complete draft", () => {
  const { start, roles } = setup({
    verify: [
      {
        files: {
          "case.test.ts":
            'import {test} from "bun:test"; test("known",()=>{});',
        },
        reply: {
          session_id: "verifier",
          result: JSON.stringify({
            expected: "known",
            conditions: [{ clause: "known", method: "test" }],
            findings: [],
            objection: "unresolved",
          }),
        },
      },
    ],
  });
  assertStopped(start(), "verification-failed");
  assertNoReview(roles());
});
