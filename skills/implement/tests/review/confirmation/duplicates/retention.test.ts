import { replayProblem } from "../../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { answer, emptyProof } from "../../fixtures/panel.ts";
import { finding, required } from "../../fixtures/evidence.ts";
import { project, sealPanel } from "../../../../scripts/review/decisions.ts";
import { tracked, effective } from "../../../../scripts/review/findings.ts";
import { tokenFor, type Report } from "../../../../scripts/review/evidence.ts";
test("an independent repair cannot erase a disputed duplicate relationship", () => {
  const empty = { findings: [], treatments: [], previous: [] };
  const check = {
    current: null,
    base: null,
    quote_valid: true,
    treatment: "quoted" as const,
  };
  const fields = ["return 2", "return 3", "lock"].map((action, i) => ({
    ...finding,
    condition: i === 2 ? "lockOwner()" : "read(null)",
    action,
    proof: emptyProof,
  }));
  const one = {
    round: 1,
    issue_digest: "d",
    tree: "a",
    self: {
      findings: fields,
      treatments: fields.map(() => check),
      previous: [],
    },
    independent: empty,
  };
  const cases = fields.map((finding, i) => ({
    key: "1-self-" + (i + 1),
    side: "self" as const,
    origin: "new" as const,
    finding,
    check,
  }));
  const panel = (cases: Report[]) => {
    const phase = "initial" as const;
    const votes = cases.map((c) =>
      answer(
        { ...c, token: tokenFor("d", phase, c) },
        c.finding.action === "lock" && c.origin === "required"
          ? { judgment: "optional" }
          : {
              ...required,
              expected: c.finding.action,
              duplicate:
                c.origin === "new" && c.key === "1-self-2" ? "1-self-1" : "",
            },
      ),
    );

    return {
      context: "d",
      lines: [finding.quote],
      scope: {},
      monitored: [],
      stages: [{ phase, cases, votes: { self: votes, independent: votes } }],
    };
  };
  const p = panel(cases);
  const a = { ...one, panel: p, ...project(p, [], one) };
  const first = { ...a, panel_seal: sealPanel(".", {}, a) };
  assert.deepEqual(
    effective(first).repairable.map((x) => x.action),
    ["lock"],
  );
  const next = tracked(first, "d").map((t) => ({ ...t, check }));
  const previous = [{ key: "1-self-3", state: "fixed", reason: "lock fixed" }];
  const two = {
    round: 2,
    issue_digest: "d",
    tree: "b",
    self: { ...empty, previous },
    independent: { ...empty, previous },
  };
  const q = panel(next);
  const r = { ...two, panel: q, ...project(q, [first], two) };
  assert.equal(
    replayProblem({
      reviews: [first, { ...r, panel_seal: sealPanel(".", {}, r) }],
    }),
    null,
  );
  assert.deepEqual(effective(r).repairable, []);
  assert.deepEqual(
    effective(r).pending.map((item) => item.action),
    ["return 2", "return 3"],
  );
  const separate = panel(next);
  const stage = separate.stages[0];
  stage.votes.independent = structuredClone(stage.votes.self);
  stage.votes.self[2].separation =
    "The second proof follows a different input path.";
  assert.deepEqual(effective(project(separate, [first], two)).repairable, []);
  stage.votes.independent[2].separation = "The paths have different effects.";
  assert.deepEqual(
    effective(project(separate, [first], two)).repairable.map(
      (item) => item.action,
    ),
    ["return 2", "return 3"],
  );
  const altered = panel(
    next.map(({ prior_duplicate: _, ...item }: Report) => item),
  );
  assert.throws(() => project(altered, [first], two), /altered report/);
});
