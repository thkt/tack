import { pendingVerification } from "../../scripts/verification/verify.ts";
import { draft, comparisonWithReason } from "./_replies.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  fakeRounds,
  CLEAN_RUN,
  implementAt,
  prepareVerification,
  roundCalls,
  useLaunchFixture,
  assertStopped,
  launchRecord,
  worktreeOf,
  replayFixture,
  type Script,
} from "../fixtures/_launch-fixture.ts";
useLaunchFixture();
const prepared = replayFixture(() => prepareVerification(fixture()));
function assertRejected(script: Script, detail: RegExp) {
  const f = prepared();
  fakeRounds(f, { ...CLEAN_RUN, ...script });
  assertStopped(implementAt(f), "verification-failed");
  const verification = launchRecord(worktreeOf(f)).verification as {
    stop: { reason: string; detail: string };
  };
  assert.equal(verification.stop.reason, "verification-failed");
  assert.match(verification.stop.detail, detail);
  assert.ok(pendingVerification(launchRecord(worktreeOf(f))));
  assert.ok(
    !roundCalls(f).some(({ role }) =>
      ["self", "independent", "continue"].includes(role),
    ),
  );
}
test("an explicit unresolved comparison conflict cannot certify a patch", () => {
  assertRejected(
    {
      compare: [
        {
          reply: {
            session_id: "c",
            result: JSON.stringify({
              reason: "checked the known case",
              conflict: "saving or rejecting require remains undecided",
              findings: [],
            }),
          },
        },
      ],
    },
    /saving or rejecting require/,
  );
});
test("coverage-only correction cannot discard the existing independent case", () => {
  const boundary = (id: string, name: string) => ({
    files: {
      "boundary.test.ts": `import test from 'node:test'; import assert from 'node:assert/strict'; test('${name}',()=>assert.equal(Math.abs(-${name}),${name}));`,
    },
    reply: draft(id, "both boundaries"),
  });
  const coverage = {
    kind: "coverage",
    clause: "both boundaries",
    example: "zero checked but ten missing",
    reason: "zero is valid",
    remaining: "add ten",
    paths: ["boundary.test.ts"],
  };
  assertRejected(
    {
      verify: [
        boundary("v", "0"),
        {
          reply: draft("v2", "both boundaries", [], {
            "boundary.test.ts": {
              replace: [boundary("v2", "10").files["boundary.test.ts"]],
            },
          }),
        },
      ],
      compare: [
        comparisonWithReason("c", "boundary checks", [coverage]),
        comparisonWithReason("c2", "boundary checks"),
      ],
    },
    /Invalid replacement: boundary\.test\.ts/,
  );
});
