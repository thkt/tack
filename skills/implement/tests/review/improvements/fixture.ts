import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkedPackage,
  commitToBase,
  assertSucceeded,
  fakeClaude,
  fakeGh,
  fakeRepairer,
  fakeReviewer,
  type Fixture,
  fixture,
  headOf,
  implementAt,
  ISSUE_REPLY,
  lastReview,
  NO_PROOF,
  prepare,
  repair,
  REPAIR_REPLY,
  reviewOut,
  runLaunch,
  SESSION_REPLY,
  reused,
  shaped,
  testProof,
  worktreeOf,
} from "../../fixtures/launcher.ts";
import { logLines } from "../../fixtures/command.ts";

export const quote = "Keep doubling finite integers.";
export const signature = "export function double(n: number) {";
export const fixed = [
  signature,
  "  if (n === 0) return 0;",
  "  if (n === 0) return 0;",
  "  return n * 2;",
  "}",
].join("\n");

export const broken = fixed.replace("return n * 2", "return Math.abs(n) * 2");
export const edit = (source: string) =>
  "cat > calc.ts <<'SRC'\n" + source + "\nSRC\n";
export const improvement = {
  locations: ["calc.ts:3"],
  condition: "double reaches the second identical zero guard",
  problem:
    "The first zero guard already returns 0. No intervening write can change n.",
  action:
    "Remove the second zero guard. Zero still returns 0 and all other inputs reach the same multiplication.",
  quote_id: 0,
  proof: NO_PROOF,
};
export const regression = {
  locations: ["calc.ts:4"],
  condition: "double(-1)",
  problem: "negative sign lost",
  action: "restore signed multiplication",
  quote_id: 1,
  evidence: {
    occurrence: "calc.ts",
    expected: "-2",
    observed: "2",
    impact: "wrong sign",
  },
  proof: testProof(
    "negative.test.ts",
    'test("signed", () => expect(double(-1)).toBe(-2));',
  ),
};
export const pending = {
  locations: ["calc.ts:4"],
  condition: "double(Infinity)",
  problem: "possibly requires saturation",
  action: "clarify saturation",
  quote_id: 1,
  proof: NO_PROOF,
  evidence: {
    occurrence: "calc.ts",
    expected: "MAX_VALUE",
    observed: "Infinity",
    impact: "overflow",
  },
};
export const assumption = {
  ...improvement,
  condition: "caller supplies a string",
  problem: "no known caller or contract for strings",
  action: "add a string type guard",
};

const preparedImprovement = reused(() => {
  const f = fixture();
  fakeGh(f, { ...ISSUE_REPLY, body: "## 範囲\n- " + quote });
  commitToBase(f, {
    ...checkedPackage('git hash-object calc.ts >> "$LOGS/checked-blobs"'),
    "other.ts": fixed + "\n",
    "calc.ts": "export const double = (n: number) => n * 2;\n",
  });
  writeFileSync(
    join(f.bin, "bun"),
    `#!/bin/sh
[ "$1" = install ] && exit 0
exec '${process.execPath}' "$@"
`,
    { mode: 0o755 },
  );
  assertSucceeded(prepare(f));
  return f;
});

const implementedImprovement = reused((source: string) => {
  const f = preparedImprovement();
  fakeClaude(f, edit(source) + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  return f;
});

export function start(findings: Record<string, unknown>[], source = fixed) {
  const f = implementedImprovement(source);
  fakeReviewer(f, {
    independent: { reply: shaped("review", findings) },
  });
  reviewOut(f);
  return f;
}

export function dispatch(f: Fixture, source: string) {
  fakeRepairer(f, edit(source) + REPAIR_REPLY);
  assertSucceeded(repair(f));
  assert.equal(
    readFileSync(join(worktreeOf(f), "calc.ts"), "utf8").trimEnd(),
    source,
  );
  return readFileSync(join(f.logs, "repair-stdin"), "utf8");
}
export function settled(f: Fixture) {
  assert.equal(lastReview(f).verdict, "accepted");

  const calls = logLines(f, "calls");
  assertSucceeded(runLaunch(f));
  assert.equal(logLines(f, "checked-blobs").at(-1), headOf(f, "HEAD:calc.ts"));
  assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
  assert.deepEqual(logLines(f, "calls"), calls);
}
