import { replayProblem } from "../../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  initialPanel,
  finding,
  missing,
  optional,
  required,
} from "../../fixtures/evidence.ts";
import { project } from "../../../../scripts/review/verdict.ts";
import { sealPanel } from "../../../../scripts/review/records.ts";
import { tracked } from "../../../../scripts/review/findings.ts";
import {
  type Report,
  type Evaluation,
} from "../../../../scripts/review/evidence.ts";
test("a new watch conflict stays unresolved on replay", () => {
  const check = missing.self.treatments[0],
    good = {
      ...check,
      current: { verdict: "passes" as const, output: "ok" },
      treatment: "not-shown" as const,
    };
  const history: Record<string, unknown>[] = [];
  function make(cases: Report[], choices: Partial<Evaluation>[]) {
    const fresh = cases.filter((c) => c.origin === "new");
    const src = {
      ...missing,
      round: history.length + 1,
      tree: "t" + history.length,
      self: {
        findings: fresh.map((c) => c.finding),
        treatments: fresh.map((c) => c.check),
      },
    };
    const panel = initialPanel(cases, choices);
    return { src, panel };
  }
  function save({ src, panel }: ReturnType<typeof make>) {
    const r = { ...src, panel, ...project(panel, history, src) };
    history.push({ ...r, panel_seal: sealPanel(".", {}, r) });
    return r;
  }
  const fresh = (n: number) => ({
    key: "1-self-" + n,
    origin: "new" as const,
    side: "self" as const,
    finding: { ...finding, condition: "case" + n },
    check: good,
  });
  const one = save(
    make(
      [fresh(1), fresh(2)],
      [optional, { ...optional, duplicate: "1-self-1" }],
    ),
  );
  assert.equal(replayProblem({ reviews: history }), null);
  const next = tracked(one, "d").map((t) => ({ ...t, check }));
  const second = make(next, [required, { ...required, expected: "3" }]);
  const saved = save(second);
  assert.equal(saved.verdict, "rejected");
  assert.equal(replayProblem({ reviews: history }), null);
});
