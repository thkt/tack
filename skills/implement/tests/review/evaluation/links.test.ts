import test from "node:test";
import assert from "node:assert/strict";
import { verificationKeys } from "../../../scripts/review/evidence.ts";
import { finding, missing } from "../fixtures/evidence.ts";
import { answer } from "../fixtures/answers.ts";
test("verification follows assessment links and prior candidates in both directions", () => {
  const cases = [
    "leader",
    "duplicate",
    "changed",
    "dependent",
    "candidate",
    "unrelated",
  ].map((key) => ({
    key,
    origin: "new" as const,
    side: "self" as const,
    finding,
    check: missing.self.treatments[0],
    ...(key === "dependent" && { prior_dependencies: ["duplicate"] }),
    ...(key === "candidate" && { prior_candidates: ["dependent"] }),
  }));
  const evaluations = cases.map((item) => answer({ ...item, token: "x" }));
  evaluations[1].duplicate = "leader";
  evaluations[2].depends_on = ["leader"];
  evaluations[2].correction = finding.proof;
  const stage = {
    phase: "initial" as const,
    cases,
    evaluations,
  };
  assert.deepEqual(
    verificationKeys(stage),
    new Set(["leader", "duplicate", "changed", "dependent", "candidate"]),
  );
});
