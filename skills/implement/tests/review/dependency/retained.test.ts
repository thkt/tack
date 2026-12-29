import test from "node:test";
import assert from "node:assert/strict";
import { checkVotes, tokenFor } from "../../../scripts/review/evidence.ts";
import { answer } from "../fixtures/panel.ts";
import { finding, missing, required } from "../fixtures/evidence.ts";
test("an assessor can retain the recorded dependency on a silently monitored proof", () => {
  const c = {
    key: "1-self-3",
    origin: "watch" as const,
    side: "self" as const,
    finding,
    check: missing.self.treatments[0],
    prior_dependencies: ["1-self-1"],
  };
  const stage = (depends_on: string[]) => {
    const v = answer(
      { ...c, token: tokenFor("d", "initial", c) },
      { ...required, depends_on },
    );
    return {
      phase: "initial" as const,
      cases: [c],
      votes: { self: [v], independent: [v] },
    };
  };
  assert.throws(
    () => checkVotes(stage(["unknown"]), "d", [finding.quote], []),
    /unknown dependency/,
  );
  assert.doesNotThrow(() =>
    checkVotes(stage(["1-self-1"]), "d", [finding.quote], []),
  );
});
