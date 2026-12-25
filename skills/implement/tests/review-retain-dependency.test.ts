import test from "node:test";
import assert from "node:assert/strict";
import { answer, emptyProof } from "./_panel.ts";
import { finding, required } from "./_evidence.ts";
import { project, effective, tracked } from "../scripts/decisions.ts";
import { tokenFor, type Report, type Vote } from "../scripts/evidence.ts";
test("an unrelated repair does not silently drop an unresolved dependency", () => {
  const check = {
    current: null,
    base: null,
    quote_valid: true,
    treatment: "quoted" as const,
  };
  const fields = ["order", "dependent", "lock"].map((condition) => ({
    ...finding,
    condition,
    proof: emptyProof,
  }));
  const side = {
      findings: fields,
      treatments: fields.map(() => check),
      previous: [],
    },
    empty = { findings: [], treatments: [], previous: [] };
  const one = {
    round: 1,
    issue_digest: "d",
    tree: "a",
    self: side,
    independent: empty,
  };
  const cases = fields.map((finding, i) => ({
    key: "1-self-" + (i + 1),
    side: "self" as const,
    origin: "new" as const,
    finding,
    check,
  }));
  const panel = (cases: Report[], choices: Partial<Vote>[]) => {
    const votes = cases.map((c, i) =>
      answer({ ...c, token: tokenFor("d", "initial", c) }, choices[i]),
    );
    return {
      context: "d",
      lines: [finding.quote],
      scope: {},
      monitored: [],
      stages: [
        {
          phase: "initial" as const,
          cases,
          votes: { self: votes, independent: votes },
        },
      ],
    };
  };
  const p = panel(cases, [
    {},
    { ...required, depends_on: ["1-self-1"] },
    required,
  ]);
  const first = { ...one, panel: p, ...project(p, [], one) };
  assert.deepEqual(
    effective(first).repairable.map((x) => x.condition),
    ["lock"],
  );
  const next = tracked(first, "d", [first]).map((t) => ({ ...t, check }));
  const previous = [
    { key: "1-self-2", state: "open", reason: "still depends on order" },
    { key: "1-self-3", state: "fixed", reason: "lock fixed" },
  ];
  const two = {
    round: 2,
    issue_digest: "d",
    tree: "b",
    self: { ...empty, previous },
    independent: { ...empty, previous },
  };
  const q = panel(
    next,
    next.map((c) =>
      c.finding.condition === "order"
        ? {}
        : c.finding.condition === "lock"
          ? { priority: "optional", question: "" }
          : required,
    ),
  );
  const result = project(q, [first], two);
  assert.deepEqual(effective(result).repairable, []);
  assert.deepEqual(
    effective(project(JSON.parse(JSON.stringify(q)), [first], two)).repairable,
    [],
  );
  const cleared = {
    ...result,
    decisions: [
      { key: "1-self-1", judgment: "waive", reason: "order is unspecified" },
    ],
  };
  assert.deepEqual(
    effective(cleared).repairable.map((item) => item.condition),
    ["dependent"],
  );
  const changed = tracked(first, "changed", [first]);
  assert.deepEqual(changed.map((item) => item.key).sort(), [
    "1-self-2",
    "1-self-3",
  ]);
  for (const item of changed)
    assert.ok(!("prior_dependencies" in item), item.key);
});
