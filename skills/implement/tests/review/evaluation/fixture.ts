import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { type Panel } from "../../../scripts/review/findings.ts";
import {
  fakeReviewer,
  FINDING,
  type Fixture,
  lastReview,
  proofImplemented,
  QUOTED,
  shaped,
  testProof,
} from "../../fixtures/launcher.ts";

export function scenario(
  options: object,
  finding: Record<string, unknown> = { ...FINDING, ...QUOTED },
) {
  const f = proofImplemented();
  fakeReviewer(f, {
    independent: { reply: shaped("review", [finding]) },
  });
  writeFileSync(join(f.logs, "assessment.json"), JSON.stringify(options));
  return f;
}

export const panelOf = (f: Fixture) => lastReview(f).panel as Panel;
export const unresolved = {
  judgment: "human-decision",
  missing: ["expected result"],
  question: "Is this covered?",
};

export const defective = {
  judgment: "invalid-proof",
  missing: ["implementation measurement"],
  verification: "mock only",
};

export const positive = testProof(
  "positive.test.ts",
  'test("positive", () => expect(double(1)).toBe(2));',
);
