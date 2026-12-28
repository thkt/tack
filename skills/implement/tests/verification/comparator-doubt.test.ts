import test from "node:test";
import { rechecked, draft, comparisonWithReason } from "./_replies.ts";
import {
  fixture,
  fakeGh,
  fakeRounds,
  ISSUE_REPLY,
  IMPLEMENTED,
  CLEAN_REVIEWS,
  assertSucceeded,
  useLaunchFixture,
  startIssue,
} from "../fixtures/_launch-fixture.ts";
useLaunchFixture();
test("a doubt raised by the comparator can be resolved with an additional independent test", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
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
        reply: draft("v", "known and resolved"),
      },
      {
        reply: draft("v2", "known and resolved", [], {
          "resolved.test.ts": {
            append: 'import test from "node:test"; test("resolved",()=>{});',
          },
        }),
      },
    ],
    compare: [
      comparisonWithReason("c", "checked the agreement", [question]),
      rechecked("c2"),
    ],
  });
  assertSucceeded(startIssue(f));
});
