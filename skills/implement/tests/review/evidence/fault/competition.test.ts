import { replayProblem } from "../../fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { project, sealPanel } from "../../../../scripts/review/decisions.ts";
import { tracked } from "../../../../scripts/review/findings.ts";
import {
  type Report,
  type Vote,
  type Stage,
  tokenFor,
} from "../../../../scripts/review/evidence.ts";
import { answer } from "../../fixtures/panel.ts";
import { finding, missing, optional } from "../../fixtures/evidence.ts";
test("unresolved competing faults cannot disappear when the original proof passes again", () => {
  const good = {
    ...missing.self.treatments[0],
    current: { verdict: "passes" as const, output: "ok" },
    treatment: "not-shown" as const,
  };
  const history: Record<string, unknown>[] = [];
  function add(cases: Report[], [a, b = a]: Partial<Vote>[][]) {
    const fresh = cases.filter((c) => c.origin === "new");
    const source = {
      ...missing,
      round: history.length + 1,
      tree: "t" + history.length,
      self: {
        ...missing.independent,
        findings: fresh.map((c) => c.finding),
        treatments: fresh.map((c) => c.check),
      },
    };
    const phase: Stage["phase"] = "initial";
    const votes = (x: Partial<Vote>[]) =>
      cases.map((c, i) =>
        answer({ ...c, token: tokenFor("d", phase, c) }, x[i]),
      );
    const stages = [
      { phase, cases, votes: { self: votes(a), independent: votes(b) } },
    ];
    const panel = {
      context: "d",
      lines: [finding.quote],
      scope: {},
      monitored: [],
      stages,
    };
    const r = { ...source, panel, ...project(panel, history, source) };
    history.push({ ...r, panel_seal: sealPanel(".", {}, r) });
    assert.equal(replayProblem({ reviews: history }), null);
    return r;
  }
  const c = {
    key: "1-self-1",
    origin: "new" as const,
    side: "self" as const,
    finding,
    check: good,
  };
  const request = (after: string) => [
    { ...optional, fault: { path: "queue.ts", before: "return 2", after } },
  ];
  const pair = [request("return 3"), request("return 4")];
  const a = add([c], pair);
  assert.equal(a.verdict, "rejected");
  const next = tracked(a, "d").map((x) => ({ ...x, check: good }));
  const b = add(next, [[optional]]);
  assert.notEqual(b.verdict, "accepted");
});
