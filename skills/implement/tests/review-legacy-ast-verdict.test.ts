import test from "node:test";
import assert from "node:assert/strict";
import { consistentRecheck } from "../scripts/rechecks.ts";
import { recordProblem } from "../scripts/review-history.ts";
test("a passing AST recheck cannot retain a reported match", () => {
  const key = "1-self-1",
    matches = [{ file: "a.ts", text: "foo()", line: 1, end_line: 1 }];
  const current = { verdict: "fails", matches, output: "" };
  const first = {
    round: 1,
    tree: "a",
    issue_digest: "d",
    required: [
      {
        key,
        side: "self" as const,
        basis: "proven",
        proof: {
          kind: "ast-grep",
          path: "",
          content: "",
          rule: "id: x\nlanguage: TypeScript\nrule:\n  pattern: foo()",
        },
        current,
        base: { verdict: "passes", matches: [], output: "" },
        reopened: [],
      },
    ],
    verdict: "rejected",
  };
  const check = (matches: unknown[]) =>
    recordProblem(".", {
      reviews: [
        first,
        {
          round: 2,
          tree: "b",
          issue_digest: "d",
          required: [],
          verdict: "accepted",
          rechecks: [
            {
              key,
              current: { verdict: "passes", matches, output: "" },
              state: "fixed",
            },
          ],
        },
      ],
    });
  const open = (hits: typeof matches) =>
    consistentRecheck(first.required[0], {
      key,
      state: "open",
      reason: "still present",
      current: { verdict: "fails", matches: hits, output: "" },
    });
  assert.equal(open(matches), true);
  assert.equal(open([]), false);
  assert.equal(open([{ ...matches[0], file: "" }]), false);
  assert.equal(open([{ ...matches[0], line: 3 }]), false);
  assert.equal(check([]), null);
  assert.equal(check(matches)?.reason, "review-inconsistent");
});
