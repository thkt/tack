import test from "node:test";
import assert from "node:assert/strict";
import { project, tracked, sealPanel } from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import { finding } from "./_evidence.ts";
test("a silent passing syntax watch cannot retain a match", () => {
  const pass = {
    verdict: "passes" as const,
    matches: [] as (typeof m)[],
    output: "",
  };
  const m = { file: "a.ts", text: "read(null)", line: 1, end_line: 1 };
  const { evidence: _, ...old } = finding;
  const f = {
    ...old,
    proof: {
      kind: "ast-grep",
      path: "",
      content: "",
      rule: "id: x\nlanguage: TypeScript\nrule:\n  pattern: read(null)",
    },
  };
  const check = {
    current: pass,
    base: pass,
    treatment: "not-shown" as const,
    quote_valid: true,
  };
  const empty = { findings: [], treatments: [], previous: [] };
  const first = {
    round: 1,
    tree: "a",
    issue_digest: "d",
    verdict: "accepted",
    required: [],
    self: { ...empty, findings: [f], treatments: [check] },
    independent: empty,
  };
  const source = {
    round: 2,
    tree: "b",
    issue_digest: "d",
    self: empty,
    independent: empty,
  };
  const watch = tracked(first, "d", [first])[0];
  const accepts = (matches: (typeof m)[], base = pass) => {
    const panel = {
      context: "ctx",
      scope: {},
      lines: [f.quote],
      stages: [],
      monitored: [
        { ...watch, check: { ...check, base, current: { ...pass, matches } } },
      ],
    };
    const record = { ...source, panel, ...project(panel, [first], source) };
    const second = { ...record, panel_seal: sealPanel(".", {}, record) };
    return (
      record.verdict === "accepted" &&
      recordProblem(".", { reviews: [first, second] }) === null
    );
  };
  assert.equal(accepts([]), true);
  assert.throws(
    () => accepts([m]),
    /Missing or contradictory measurement 1-self-1/,
  );
  assert.throws(
    () => accepts([], { ...pass, matches: [m] }),
    /Missing or contradictory measurement 1-self-1/,
  );
  assert.throws(
    () => accepts([{ ...m, line: 0 }]),
    /Missing or contradictory measurement 1-self-1/,
  );
});
