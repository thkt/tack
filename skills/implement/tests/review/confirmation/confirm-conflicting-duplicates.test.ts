import test from "node:test";
import assert from "node:assert/strict";
import { answer } from "../_panel.ts";
import { finding, required, missing } from "../_evidence.ts";
import {
  tokenFor,
  checkVotes,
  consensus,
} from "../../../scripts/review/evidence.ts";
import { effective, targetOf } from "../../../scripts/review/decisions.ts";
test("confirming one disputed expectation cannot authorize both contradictory repairs", () => {
  const cases = (["self", "independent"] as const).map((side, i) => ({
    key: "1-" + side + "-1",
    side,
    origin: "new" as const,
    finding: { ...finding, action: "return " + (i + 2) },
    check: missing.self.treatments[0],
  }));
  const votes = cases.map((c, i) =>
    answer(
      { ...c, token: tokenFor("d", "initial", c) },
      {
        ...required,
        expected: String(i + 2),
        duplicate: i ? cases[0].key : "",
      },
    ),
  );
  const stage = {
    phase: "initial" as const,
    cases,
    votes: { self: votes, independent: votes },
  };
  checkVotes(stage, "d", [finding.quote], []);
  const evidence = consensus(stage);
  assert.deepEqual(
    evidence.map((e) => e.priority),
    ["pending", "pending"],
  );
  const pending = cases.map((c, i) =>
    targetOf(c.key, c.side, c.finding, c.check, evidence[i]),
  );
  const active = effective({
    pending,
    evidence,
    decisions: [
      {
        key: cases[0].key,
        judgment: "require",
        reason: "The agreed result is 2",
      },
    ],
  });
  assert.ok(!active.repairable.map((e) => e.action).includes("return 3"));
});
