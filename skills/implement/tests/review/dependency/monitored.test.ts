import test from "node:test";
import assert from "node:assert/strict";
import { checkVotes, tokenFor } from "../../../scripts/review/evidence.ts";
import { answer } from "../fixtures/panel.ts";
import { finding, missing, required } from "../fixtures/evidence.ts";
test("a reviewer may retain the recorded direct dependency omitted from the assessment batch", () => {
  const item = {
    key: "1-self-3",
    origin: "watch" as const,
    side: "self" as const,
    finding,
    check: missing.self.treatments[0],
    prior_dependencies: ["1-self-2"],
  };
  const check = (depends_on: string[]) => {
    const vote = answer(
      { ...item, token: tokenFor("d", "initial", item) },
      { ...required, depends_on },
    );
    return checkVotes(
      {
        phase: "initial" as const,
        cases: [item],
        votes: { self: [vote], independent: [vote] },
      },
      "d",
      [finding.quote],
      [],
    );
  };
  assert.throws(() => check(["unknown"]), /unknown dependency/);
  assert.doesNotThrow(() => check(["1-self-2"]));
});
