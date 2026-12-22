import test from "node:test";
import assert from "node:assert/strict";
import { project, sealPanel } from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import { tokenFor } from "../scripts/evidence.ts";
import { answer } from "./_panel.ts";
import { finding, missing, optional } from "./_evidence.ts";
test("a passing test measurement cannot contain assertion failures", () => {
  const read = (
    failures?: { line: number; column: number; message: string }[],
  ) => {
    const current = { verdict: "passes" as const, output: "", failures };
    const check = {
      ...missing.self.treatments[0],
      current,
      treatment: "not-shown" as const,
    };
    const c = {
      key: "1-self-1",
      origin: "new" as const,
      side: "self" as const,
      finding,
      check,
    };
    const src = {
      ...missing,
      self: { findings: [finding], treatments: [check] },
    };
    const v = answer({ ...c, token: tokenFor("d", "initial", c) }, optional);
    const panel = {
      context: "d",
      scope: {},
      lines: [finding.quote],
      monitored: [],
      stages: [
        {
          phase: "initial" as const,
          cases: [c],
          votes: { self: [v], independent: [v] },
        },
      ],
    };
    try {
      const r = { ...src, panel, ...project(panel, [], src) };
      return (
        r.verdict === "accepted" &&
        recordProblem(".", {
          reviews: [{ ...r, panel_seal: sealPanel(".", {}, r) }],
        }) === null
      );
    } catch {
      return false;
    }
  };
  assert.equal(read(), true);
  assert.equal(read([]), true);
  assert.equal(read([{ line: 1, column: 1, message: "wrong" }]), false);
});
