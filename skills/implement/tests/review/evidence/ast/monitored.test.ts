import { replayProblem } from "../../fixtures/replay.ts";
import { dependencyHistory } from "../../dependency/fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { project } from "../../../../scripts/review/verdict.ts";
import { sealPanel } from "../../../../scripts/review/records.ts";
import { finding, optional } from "../../fixtures/evidence.ts";
test("a silent passing syntax watch cannot retain a match", () => {
  const pass = {
    verdict: "passes" as const,
    matches: [] as (typeof m)[],
    output: "",
  };
  const m = { file: "a.ts", text: "read(null)", line: 1, end_line: 1 };
  const f = {
    ...finding,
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
  const { add, history, fresh } = dependencyHistory();
  const [watch] = add(
    [{ ...fresh("1-self-1", check), finding: f }],
    [optional],
  );
  const [first] = history;
  const source = {
    round: 2,
    tree: "b",
    issue_digest: "d",
    self: empty,
    independent: empty,
  };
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
      replayProblem({ reviews: [first, second] }) === null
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
