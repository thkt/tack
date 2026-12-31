import test from "node:test";
import assert from "node:assert/strict";

import { project, panelContext } from "../../../../scripts/review/decisions.ts";
import { tracked } from "../../../../scripts/review/findings.ts";
import { tokenFor } from "../../../../scripts/review/evidence.ts";
import { finding, optional } from "../../fixtures/evidence.ts";
import { answer, emptyProof } from "../../fixtures/panel.ts";
test("an accepted panel cannot leave both previous judgments open", () => {
  const key = "1-self-1";
  const check = {
    current: null,
    base: null,
    quote_valid: true,
    treatment: "quoted" as const,
  };
  const { evidence: _, ...old } = finding;
  const first = {
    round: 1,
    tree: "a",
    issue_digest: "d",
    required: [
      {
        ...old,
        proof: emptyProof,
        key,
        side: "self",
        basis: "quoted",
        current: null,
        base: null,
        reopened: [],
      },
    ],
    verdict: "rejected",
  };
  const side = {
    findings: [],
    treatments: [],
    previous: [{ key, state: "open", reason: "still missing" }],
  };
  const source = {
    round: 2,
    tree: "b",
    issue_digest: "d",
    self: side,
    independent: side,
  };
  const context = panelContext(".", {}, source);
  const item = { ...tracked(first, "d")[0], check };
  const vote = answer(
    { ...item, token: tokenFor(context, "initial", item) },
    optional,
  );
  const panel = {
    context,
    lines: [finding.quote],
    scope: {},
    stages: [
      {
        phase: "initial" as const,
        cases: [item],
        votes: { self: [vote], independent: [vote] },
      },
    ],
  };
  const fixed = {
    ...side,
    previous: [{ key, state: "fixed", reason: "verified" }],
  };
  assert.equal(
    project(panel, [first], { ...source, self: fixed, independent: fixed })
      .verdict,
    "accepted",
  );
  for (const self of [side, fixed])
    assert.throws(
      () => project(panel, [first], { ...source, self }),
      /Unresolved reviewer judgment/,
    );
});
