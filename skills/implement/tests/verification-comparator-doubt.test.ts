import test from "node:test";
import { rechecked } from "./_verification-replies.ts";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  assertSucceeded,
  run,
  useLaunchFixture,
} from "./_launch-fixture.ts";
useLaunchFixture();
test("a doubt raised by the comparator can be resolved with an additional independent test", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  const draft = (id: string) => ({
    session_id: id,
    result: JSON.stringify({ expected: "known and resolved", findings: [] }),
  });
  const compare = (id: string, findings: unknown[]) => ({
    reply: {
      session_id: id,
      result: JSON.stringify({ reason: "checked the agreement", findings }),
    },
  });
  const question = {
    kind: "question",
    clause: "V1",
    example: "save or reject require",
    reason: "two readings",
    remaining: "resolve against the agreement",
  };
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    implement: [IMPLEMENTED],
    verify: [
      {
        files: {
          "known.test.ts":
            'import test from "node:test"; test("known",()=>{});',
        },
        reply: draft("v"),
      },
      {
        files: {
          "resolved.test.ts":
            'import test from "node:test"; test("resolved",()=>{});',
        },
        reply: draft("v2"),
      },
    ],
    compare: [compare("c", [question]), rechecked("c2")],
  });
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  assertSucceeded(run(f, (plan.next as { args: string[] }).args));
});
