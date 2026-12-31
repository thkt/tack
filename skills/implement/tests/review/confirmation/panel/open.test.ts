import test from "node:test";
import assert from "node:assert/strict";

import { project } from "../../../../scripts/review/decisions.ts";
import { tracked } from "../../../../scripts/review/findings.ts";
import { finding, optional, initialPanel } from "../../fixtures/evidence.ts";
import { emptyProof } from "../../fixtures/panel.ts";
test("an open independent finding blocks acceptance even after a saved self review marked it fixed", () => {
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
    independent: side,
  };
  const panel = initialPanel(
    [{ ...tracked(first, "d")[0], check }],
    [optional],
  );
  const fixed = {
    ...side,
    previous: [{ key, state: "fixed", reason: "verified" }],
  };
  assert.equal(
    project(panel, [first], { ...source, independent: fixed }).verdict,
    "accepted",
  );
  for (const record of [
    source,
    { ...source, self: side },
    { ...source, self: fixed },
  ])
    assert.throws(
      () => project(panel, [first], record),
      /Unresolved reviewer judgment/,
    );
});
