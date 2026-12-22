import test from "node:test";
import assert from "node:assert/strict";
import { project, tracked } from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import { recheckOf } from "../scripts/rechecks.ts";
import { finding, missing, optional, failed } from "./_evidence.ts";
import { answer } from "./_panel.ts";
import { tokenFor } from "../scripts/evidence.ts";
test("a newly introduced match can disappear while an old match enters scope", async () => {
  const key = "1-self-1",
    m = { file: "a.ts", line: 1, end_line: 1, text: "read(null)" },
    base = { ...failed, matches: [m] },
    current = { ...failed, matches: [m, { ...m, file: "b.ts" }] };
  const f = {
    ...finding,
    quote: "",
    proof: {
      kind: "ast-grep",
      path: "",
      content: "",
      rule: "id: check\nlanguage: TypeScript\nrule:\n  pattern: read(null)",
    },
  };
  const first = {
    round: 1,
    tree: "a",
    issue_digest: "d",
    required: [
      {
        ...f,
        key,
        side: "self" as const,
        basis: "proven",
        current,
        base,
        reopened: [],
      },
    ],
    verdict: "rejected",
  };
  assert.equal(recordProblem(".", { reviews: [first] }), null);
  const recheck = await recheckOf(first.required[0], base, async () => ({
    scope: new Map([["a.ts", [m]]]),
  }));
  assert.equal(recheck.state, "fixed");
  const check = {
    current: base,
    base,
    treatment: "in-scope" as const,
    quote_valid: false,
    in_scope: [m],
    out_of_scope: [],
  };
  const c = { ...tracked(first, "d")[0], check, recheck };
  const v = answer({ ...c, token: tokenFor("d", "initial", c) }, optional);
  const panel = {
    context: "d",
    scope: {},
    lines: [],
    monitored: [],
    stages: [
      {
        phase: "initial" as const,
        cases: [c],
        votes: { self: [v], independent: [v] },
      },
    ],
  };
  assert.doesNotThrow(() =>
    project(panel, [first], {
      round: 2,
      issue_digest: "d",
      tree: "b",
      self: missing.independent,
      independent: missing.independent,
    }),
  );
  const different = { ...c, check: { ...check, current } };
  const vote = answer(
    { ...different, token: tokenFor("d", "initial", different) },
    optional,
  );
  const invalid = {
    ...panel,
    stages: [
      {
        phase: "initial" as const,
        cases: [different],
        votes: { self: [vote], independent: [vote] },
      },
    ],
  };
  assert.throws(
    () =>
      project(invalid, [first], {
        round: 2,
        issue_digest: "d",
        tree: "b",
        self: missing.independent,
        independent: missing.independent,
      }),
    /Contradictory recheck/,
  );
});
