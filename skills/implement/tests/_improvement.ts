import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkedPackage,
  commitToBase,
  assertStopped,
  assertSucceeded,
  CLEAN,
  fakeClaude,
  fakeGh,
  fakeRepairer,
  fakeReviewer,
  type Fixture,
  fixture,
  git,
  headOf,
  implementAt,
  ISSUE_REPLY,
  lastReview,
  logLines,
  NO_PROOF,
  prepare,
  publishable,
  repair,
  REPAIR_REPLY,
  reviewOut,
  runLaunch,
  SESSION_REPLY,
  fakeRounds,
  replayFixture,
  reused,
  roundCalls,
  storedLaunch,
  shaped,
  testProof,
  worktreeOf,
} from "./_launch-fixture.ts";

export const quote = "Keep doubling finite integers.";
export const signature = "export function double(n: number) {";
export const fixed = [
  signature,
  "  if (n === 0) return 0;",
  "  if (n === 0) return 0;",
  "  return n * 2;",
  "}",
].join("\n");
export const simpler = fixed.replace("  if (n === 0) return 0;\n", "");
export const broken = fixed.replace("return n * 2", "return Math.abs(n) * 2");
export const edit = (source: string) =>
  "cat > calc.ts <<'SRC'\n" + source + "\nSRC\n";
export const improvement = {
  location: "calc.ts:3",
  condition: "double reaches the second identical zero guard",
  problem:
    "The first zero guard already returns 0. No intervening write can change n.",
  action:
    "Remove the second zero guard. Zero still returns 0 and all other inputs reach the same multiplication.",
  quote: "",
  proof: NO_PROOF,
};
export const regression = {
  location: "calc.ts:4",
  condition: "double(-1)",
  problem: "negative sign lost",
  action: "restore signed multiplication",
  quote,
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
  location: "calc.ts:4",
  condition: "double(Infinity)",
  problem: "possibly requires saturation",
  action: "clarify saturation",
  quote,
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

export function nominate(f: Fixture, findings: Record<string, unknown>[]) {
  writeFileSync(
    join(f.logs, "improvement-votes"),
    JSON.stringify(
      Object.fromEntries(
        findings
          .filter((item) => item !== assumption && !item.evidence)
          .map((item) => [
            item.condition,
            {
              kind:
                item.condition === "Every call allocates 2048 equal products"
                  ? "performance"
                  : "design",
              basis: item.problem,
              preserve: item.action,
            },
          ]),
      ),
    ),
  );
}

export const confirmed =
  "Two zero guards became one in double. Zero still returns zero and all nonzero inputs reach unchanged signed multiplication.";

export function compare(
  f: Fixture,
  self: string,
  independent: string,
  findings: Record<string, unknown>[] = [],
) {
  const side = (session: string, verified: string) => ({
    reply: {
      ...shaped(session),
      structured_output: {
        findings: session === "self" ? findings : [],
        verified,
      },
    },
  });
  fakeReviewer(f, {
    self: side("self", self),
    independent: side("independent", independent),
  });
  reviewOut(f);
  const saved = lastReview(f);
  assert.equal((saved.self as { verified: string }).verified, self);
  assert.equal(
    (saved.independent as { verified: string }).verified,
    independent,
  );
}

const preparedImprovement = reused("improvement-base", (guard: boolean) => {
  const f = fixture();
  fakeGh(f, { ...ISSUE_REPLY, body: "## 範囲\n- " + quote });
  commitToBase(f, {
    ...(guard && { "products.test.ts": products.content }),
    ...checkedPackage(
      (guard ? "bun test ./products.test.ts && " : "") +
        'git hash-object calc.ts >> "$LOGS/checked-blobs"',
    ),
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

const implementedImprovement = reused(
  "improvement-implementation",
  (source: string, guard: boolean) => {
    const f = preparedImprovement(guard);
    fakeClaude(f, edit(source) + SESSION_REPLY);
    assertSucceeded(implementAt(f));
    return f;
  },
);

export function start(
  findings: Record<string, unknown>[],
  source = fixed,
  guard = false,
) {
  const f = implementedImprovement(source, guard);
  nominate(f, findings);
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self", findings) } });
  reviewOut(f);
  return f;
}

export const reviewedImprovement = reused("reviewed-improvement", () =>
  start([improvement]),
);
export const reviewedRegression = reused(
  "reviewed-regression-and-improvement",
  () => start([regression, improvement], broken),
);

export const reviewedAfterRepair = replayFixture(() => {
  const f = reviewedRegression();
  dispatch(f, fixed);
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self", [improvement]) } });
  reviewOut(f);
  return f;
});

export function amend(f: Fixture) {
  const before = headOf(f);
  const tree = headOf(f, "HEAD^{tree}");
  assert.equal(git(worktreeOf(f), "write-tree"), tree);
  git(worktreeOf(f), "commit", "--amend", "-q", "-m", "Clarify doubling");
  assert.notEqual(headOf(f), before);
  assert.equal(headOf(f, "HEAD^{tree}"), tree);
  assert.equal(git(worktreeOf(f), "write-tree"), tree);
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "");
}

export function vote(verified = confirmed, keep = true, extra = {}) {
  return {
    findings: [],
    verified,
    assessment: {
      keep,
      behavior: verified,
      reduction: verified,
      gaps: keep ? [] : [verified],
      performance: false,
      conditions: "",
      before: "",
      after: "",
      ...extra,
    },
  };
}

export function trialReply(
  session_id: string,
  structured_output: object = vote(),
) {
  return { reply: { session_id, structured_output } };
}

export function trialAgent(
  f: Fixture,
  source: string,
  self = vote(),
  independent = vote(),
  during = "",
) {
  const answer = (side: string, output: unknown) =>
    JSON.stringify({ session_id: side, structured_output: output });
  fakeClaude(
    f,
    `case "$TACK_LAUNCH_SIDE" in
    self|independent)
      side="$TACK_LAUNCH_SIDE"
      cp "$prompt_file" "$LOGS/trial-$side"
      if [ "$side" = self ]; then
        cat <<'JSON'
${answer("self", self)}
JSON
      else
        cat <<'JSON'
${answer("independent", independent)}
JSON
      fi;;
    *)
      echo call >> "$LOGS/repair-calls"
      cp "$prompt_file" "$LOGS/repair-stdin"
      ${edit(source)}
      ${during}
      ${REPAIR_REPLY} ;;
  esac`,
  );
}

export function dispatch(
  f: Fixture,
  source: string,
  self = vote(),
  independent = vote(),
  during = "",
) {
  if (lastReview(f).required.length)
    fakeRepairer(f, edit(source) + REPAIR_REPLY);
  else trialAgent(f, source, self, independent, during);
  assertSucceeded(repair(f));
  const trial = storedLaunch(f).repairs.at(-1).trial;
  if (trial)
    assert.equal(
      readFileSync(join(trial.dir, "calc.ts"), "utf8"),
      source + "\n",
    );
  else assert.equal(git(worktreeOf(f), "show", "HEAD:calc.ts"), source);
  return readFileSync(join(f.logs, "repair-stdin"), "utf8");
}

export function settled(f: Fixture) {
  assert.equal(lastReview(f).verdict, "accepted");
  assert.equal(logLines(f, "checked-blobs").at(-1), headOf(f, "HEAD:calc.ts"));
  const calls = logLines(f, "calls");
  assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
  assert.deepEqual(logLines(f, "calls"), calls);
}

export const peerAmend = (f: Fixture) => `(
  cd "${worktreeOf(f)}" && echo "later edit" > peer.txt &&
  git add peer.txt && git -c user.name=Peer commit --amend --no-edit -q
) || exit 1`;

export const branch = {
  ...improvement,
  condition: "Both arms compute n * 2",
  problem: "The sign test has identical outcomes and no side effects.",
  action: "Remove the sign branch and return the same product for either sign.",
};
export const branched = simpler.replace(
  "return n * 2;",
  "if (n < 0) return n * 2; return n * 2;",
);

const products = testProof(
  "products.test.ts",
  [
    'test("local one", () => expect(double(1)).toBe(2));',
    'test("ordinary products", () => { for (const n of [-2, -1, -0, 0, 3, Number.MAX_SAFE_INTEGER]) expect(double(n)).toBe(n * 2); });',
  ].join("\n"),
);
export function trace(f: Fixture, condition: string, baseline: string) {
  const trials = storedLaunch(f).repairs.map(
    (entry: { trial?: unknown }) => entry.trial,
  );
  const trial = trials.findLast(
    (t: { before: string; targets: { finding: { condition: string } }[] }) =>
      t?.before === baseline &&
      t.targets.some((target) => target.finding.condition === condition),
  );
  assert.ok(trial);
  assert.ok(["keep", "skip"].includes(trial.decision));
  const votes = (trial.reviews ?? []).map(
    (r: ReturnType<typeof vote>) => r.assessment,
  );
  const missing: string[] = votes.flatMap(
    (v: ReturnType<typeof vote>["assessment"]) => v.gaps,
  );
  const reason = [
    trial.reason,
    ...votes.map((v: ReturnType<typeof vote>["assessment"]) => v.reduction),
  ]
    .filter(Boolean)
    .join(" ");
  assert.ok(reason.trim());
  const measurement = votes[0]?.conditions
    ? JSON.parse(votes[0].conditions)
    : undefined;
  return {
    adopted: trial.decision === "keep",
    resolved: trial.decision === "keep",
    reason,
    missing,
    measurement,
    reconsideredBecause: trial.targets[0].finding.problem,
  };
}

export function reconsiderGuardRemoval(split: boolean, withProof = false) {
  const f = reviewedImprovement();
  const baseline = headOf(f, "HEAD^{tree}");
  const objection = {
    ...regression,
    location: "calc.ts:3",
    proof: withProof ? regression.proof : NO_PROOF,
  };
  const reject = {
    ...vote("One guard removed but double(-1) yields 2 instead of -2.", false),
    findings: [objection],
  };
  const initial = [vote(), reject];
  fakeRounds(f, {
    repair: [
      {
        files: {
          "calc.ts": simpler.replace("n * 2", "Math.abs(n) * 2") + "\n",
        },
        reply: { session_id: "repair", result: "removed guard" },
      },
    ],
    self: [trialReply("self"), trialReply("self", split ? vote() : reject)],
    independent: [
      trialReply("independent", reject),
      trialReply("independent", reject),
    ],
  });
  const result = repair(f);
  if (split) assertStopped(result, "review-pending");
  else assertSucceeded(result);
  for (const role of ["self", "independent"]) {
    assert.equal(roundCalls(f).filter((call) => call.role === role).length, 2);
    const prompt = readFileSync(join(f.logs, role + "-1-stdin"), "utf8");
    assert.deepEqual(
      JSON.parse(prompt.trim().split("\n").at(-1)!).exchange,
      initial,
    );
  }
  assert.equal(
    roundCalls(f).filter((call) => call.role === "repair").length,
    1,
  );
  assertStopped(publishable(f), split ? "review-pending" : "not-accepted");
  return { f, baseline, objection };
}
