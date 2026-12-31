import { replayProblem } from "../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { appendReview } from "../../../scripts/review/records.ts";
import { decisionTarget } from "../../../scripts/review/decisions.ts";
import {
  tracked,
  effective,
  confirmationsOf,
} from "../../../scripts/review/findings.ts";
import { finding, missing, initialPanel } from "../fixtures/evidence.ts";
import { emptyProof } from "../fixtures/answers.ts";
import {
  type Report,
  type Evaluation,
} from "../../../scripts/review/evidence.ts";
import { sha256 } from "../../../scripts/launch/state.ts";
const key = "1-self-1";
function answered(choice: Partial<Evaluation> = {}) {
  const check = {
      current: null,
      base: null,
      quote_valid: true,
      treatment: "quoted" as const,
    },
    f = { ...finding, proof: emptyProof };
  function add(
    c: Report,
    source: Record<string, unknown>,
    h: unknown[],
    choice: Partial<Evaluation> = {},
  ): Record<string, unknown> {
    const { saved, problem } = appendReview(
      ".",
      { reviews: h },
      source,
      initialPanel([c], [choice]),
    );
    assert.equal(problem, null);
    return saved;
  }
  const a = add(
    { key, origin: "new" as const, side: "self" as const, finding: f, check },
    { ...missing, self: { findings: [f], treatments: [check] } },
    [],
  );
  const target = decisionTarget(".", {}, a),
    reason = "2 is required for read(null)",
    judgment = "require";
  a.decisions = [
    {
      target,
      key,
      reason,
      judgment,
      seal: sha256(JSON.stringify([target, key, judgment, reason])),
    },
  ];
  const side = {
    ...missing.independent,
    previous: [{ key, state: "open", reason: "unchanged" }],
  };
  const next = (vote: Partial<Evaluation>) =>
    add(
      { ...tracked(a, "d")[0], check },
      { round: 2, issue_digest: "d", tree: "b", self: side, independent: side },
      [a],
      vote,
    );
  const b = next({ question_answered: true, ...choice });
  assert.equal(replayProblem({ reviews: [a, b] }), null);
  assert.equal(confirmationsOf([a, b], "d").length, 1);
  assert.deepEqual(effective(b).pending, []);
  assert.deepEqual(
    effective(b).repairable.map((item) => item.key),
    [key],
  );
  return { a, b, next };
}
test("an unchanged contract question already answered by a person is not asked again", () => {
  const { a, next } = answered();
  for (const judgment of ["human-decision", "invalid-proof"] as const) {
    const question =
      judgment === "human-decision" ? "Which order applies to ties?" : "";
    const changed = next({ question, question_answered: false, judgment });
    assert.equal(replayProblem({ reviews: [a, changed] }), null);
    assert.deepEqual(
      effective(changed).pending.map((x) => x.question),
      [question],
    );
    assert.deepEqual(effective(changed).repairable, []);
  }
});

test("paraphrasing impact keeps the human answer", () => {
  const { a, b } = answered({ impact: "incorrect order" });
  const stored = JSON.parse(JSON.stringify({ reviews: [a, b] }));
  assert.equal(confirmationsOf(stored.reviews, "d").length, 1);
  const waiveTarget = decisionTarget(".", {}, b);
  const why = "The existing contract excludes this input";
  b.decisions = [
    {
      target: waiveTarget,
      key,
      judgment: "waive",
      reason: why,
      seal: sha256(JSON.stringify([waiveTarget, key, "waive", why])),
    },
  ];
  const revised = JSON.parse(JSON.stringify({ reviews: [a, b] }));
  assert.equal(replayProblem(revised), null);
  assert.deepEqual(confirmationsOf(revised.reviews, "d"), []);
  assert.deepEqual(effective(revised.reviews[1]).repairable, []);
});
