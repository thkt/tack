import assert from "node:assert/strict";
import test from "node:test";
import { preparedAt } from "../../scripts/launch/state.ts";
import { frozenTests } from "../../scripts/verification/independent.ts";
import {
  assertStopped,
  assertSucceeded,
  rewriteLaunch,
  useLaunchFixture,
  assertNoReview,
} from "../fixtures/launcher.ts";
import { passing, setup } from "./fixtures/setup.ts";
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
  const problem = frozenTests(preparedAt(worktree)!, "worker");
  assert.ok("reason" in problem);
  assert.equal(problem.reason, "verification-failed");
  assert.match(problem.detail, /Frozen draft required before integration/);
  const stop = assertStopped(resume(), "verification-failed");
  assert.match(String(stop.detail), /Missing verification history/);
});

test("mixed gaps stay visible together on resume and prevent implementation", () => {
  const findings = [
    {
      clause: "limit",
      example: "ten",
      reason: "boundary unspecified",
      remaining: "decide whether ten is included",
    },
    {
      clause: "latency",
      example: "load test",
      reason: "no measurement endpoint",
      remaining: "provide a measurement environment",
    },
  ];
  const { start, resume, roles } = setup({
    verify: [
      {
        reply: {
          session_id: "verifier",
          result: JSON.stringify({ expected: "pending", findings }),
        },
      },
    ],
  });
  for (const attempt of [start, resume]) {
    const result = assertStopped(attempt(), "verification-conflict", "report");
    assert.deepEqual(JSON.parse(String(result.detail)).findings, findings);
    assert.partialDeepStrictEqual(result.next, {
      condition: "verification-incomplete",
    });
  }
  assert.deepEqual(roles(), ["verify"]);
});

for (const [field, result, reason] of [
  ["expected", { findings: [] }, /Missing test patch or expected results/],
  ["findings", { expected: "ready" }, /Missing or invalid draft findings/],
  ["feature details", { preflight: "feature" }, /Unexpected draft fields/],
] as const)
  test(`a draft without ${field} cannot authorize integration`, () => {
    const { start, roles } = setup({
      verify: [
        {
          files: { "result.test.ts": passing },
          reply: { session_id: "verifier", result: JSON.stringify(result) },
        },
      ],
    });
    const stop = assertStopped(start(), "verification-failed");
    assert.match(String(stop.detail), reason);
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
