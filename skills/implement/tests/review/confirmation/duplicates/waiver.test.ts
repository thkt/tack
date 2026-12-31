import { replayProblem } from "../../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  project,
  sealPanel,
  decisionTarget,
} from "../../../../scripts/review/decisions.ts";
import { effective } from "../../../../scripts/review/findings.ts";
import { tokenFor } from "../../../../scripts/review/evidence.ts";
import { sha256 } from "../../../../scripts/launch/state.ts";
import { answer } from "../../fixtures/panel.ts";
import { finding, required, missing } from "../../fixtures/evidence.ts";
test("an invalid proof for a waived conflicting outcome cannot block the confirmed valid repair", () => {
  const cases = [2, 3].map((n, i) => ({
    key: "1-self-" + (i + 1),
    origin: "new" as const,
    side: "self" as const,
    finding: {
      ...finding,
      action: "return " + n,
      proof: {
        ...finding.proof,
        path: n + ".test.ts",
        content: "assert.equal(read(null)," + n + ")",
      },
    },
    check: missing.self.treatments[0],
  }));
  const phase = "initial" as const;
  const votes = cases.map((c, i) =>
    answer(
      { ...c, token: tokenFor("d", phase, c) },
      i
        ? {
            expected: "3",
            duplicate: cases[0].key,
            judgment: "invalid-proof",
          }
        : required,
    ),
  );
  const stages = [{ phase, cases, votes: { self: votes, independent: votes } }];
  const panel = {
    context: "d",
    lines: [finding.quote],
    scope: {},
    stages,
    monitored: [],
  };
  const source = {
    ...missing,
    self: {
      findings: cases.map((c) => c.finding),
      treatments: cases.map((c) => c.check),
    },
  };
  const r = { ...source, panel, ...project(panel, [], source) };
  interface SavedReview extends Record<string, unknown> {
    decisions?: unknown[];
  }
  const saved: SavedReview = { ...r, panel_seal: sealPanel(".", {}, r) };
  for (const [i, judgment] of ["require", "waive"].entries()) {
    const key = cases[i].key,
      reason = "only 2 is agreed",
      target = decisionTarget(".", {}, saved);
    saved.decisions = [
      ...(saved.decisions ?? []),
      {
        key,
        reason,
        judgment,
        target,
        seal: sha256(JSON.stringify([target, key, judgment, reason])),
      },
    ];
    if (judgment === "require")
      assert.deepEqual(effective(saved).repairable, []);
  }
  const stored = JSON.parse(JSON.stringify({ reviews: [saved] }));
  assert.equal(replayProblem(stored), null);
  const active = effective(stored.reviews[0]);
  assert.deepEqual(active.pending, []);
  assert.deepEqual(
    active.repairable.map((x) => x.action),
    ["return 2"],
  );
});
