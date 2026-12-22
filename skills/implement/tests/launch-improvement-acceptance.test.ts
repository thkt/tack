import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  checkedPackage,
  commitToBase,
  assertStopped,
  assertSucceeded,
  callCount,
  CLEAN,
  commitFile,
  decideFinding,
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
  signalWhileCommandWaits,
  launchFile,
  outputOf,
  shaped,
  testProof,
  useLaunchFixture,
  worktreeOf,
  writeCommand,
} from "./_launch-fixture.ts";

useLaunchFixture();

const quote = "Keep doubling finite integers.";
const signature = "export function double(n: number) {";
const fixed = [
  signature,
  "  if (n === 0) return 0;",
  "  if (n === 0) return 0;",
  "  return n * 2;",
  "}",
].join("\n");
const simpler = fixed.replace("  if (n === 0) return 0;\n", "");
const broken = fixed.replace("return n * 2", "return Math.abs(n) * 2");
const edit = (source: string) => "cat > calc.ts <<'SRC'\n" + source + "\nSRC\n";
const improvement = {
  location: "calc.ts:3",
  condition: "double reaches the second identical zero guard",
  problem:
    "The first zero guard already returns 0. No intervening write can change n.",
  action:
    "Remove the second zero guard. Zero still returns 0 and all other inputs reach the same multiplication.",
  quote: "",
  proof: NO_PROOF,
};
const regression = {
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
const pending = {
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
const assumption = {
  ...improvement,
  condition: "caller supplies a string",
  problem: "no known caller or contract for strings",
  action: "add a string type guard",
};

function nominate(f: Fixture, findings: Record<string, unknown>[]) {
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

const confirmed =
  "Two zero guards became one in double. Zero still returns zero and all nonzero inputs reach unchanged signed multiplication.";

function compare(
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
  if (guard) commitFile(f.repo, "products.test.ts", products.content);
  commitToBase(
    f,
    checkedPackage(
      (guard ? "bun test ./products.test.ts && " : "") +
        'git hash-object calc.ts >> "$LOGS/checked-blobs"',
    ),
  );
  writeCommand(
    join(f.bin, "bun"),
    `#!/bin/sh
[ "$1" = install ] && exit 0
exec '${process.execPath}' "$@"
`,
  );
  commitFile(f.repo, "other.ts", fixed + "\n");
  commitFile(
    f.repo,
    "calc.ts",
    "export const double = (n: number) => n * 2;\n",
  );
  git(f.repo, "push", "-q", "origin", "main");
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

function start(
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

const reviewedImprovement = reused("reviewed-improvement", () =>
  start([improvement]),
);
const reviewedRegression = reused("reviewed-regression-and-improvement", () =>
  start([regression, improvement], broken),
);

const reviewedAfterRepair = replayFixture(() => {
  const f = reviewedRegression();
  dispatch(f, fixed);
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self", [improvement]) } });
  reviewOut(f);
  return f;
});

function amend(f: Fixture) {
  const before = headOf(f);
  const tree = headOf(f, "HEAD^{tree}");
  assert.equal(git(worktreeOf(f), "write-tree"), tree);
  git(worktreeOf(f), "commit", "--amend", "-q", "-m", "Clarify doubling");
  assert.notEqual(headOf(f), before);
  assert.equal(headOf(f, "HEAD^{tree}"), tree);
  assert.equal(git(worktreeOf(f), "write-tree"), tree);
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "");
}

function vote(verified = confirmed, keep = true, extra = {}) {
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

function trialReply(session_id: string, structured_output: object = vote()) {
  return { reply: { session_id, structured_output } };
}

function trialAgent(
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

function dispatch(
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
  const trial = JSON.parse(launchFile(f)).repairs.at(-1).trial;
  if (trial)
    assert.equal(
      readFileSync(join(trial.dir, "calc.ts"), "utf8"),
      source + "\n",
    );
  else assert.equal(git(worktreeOf(f), "show", "HEAD:calc.ts"), source);
  return readFileSync(join(f.logs, "repair-stdin"), "utf8");
}

function settled(f: Fixture) {
  assert.equal(lastReview(f).verdict, "accepted");
  assert.equal(logLines(f, "checked-blobs").at(-1), headOf(f, "HEAD:calc.ts"));
  const calls = logLines(f, "calls");
  assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
  assert.deepEqual(logLines(f, "calls"), calls);
}

for (const findings of [
  [],
  [assumption],
  [
    {
      ...improvement,
      location: "other.ts:3",
      condition: "duplicate guard in untouched other.ts",
    },
  ],
]) {
  test(
    "no extra turn for " + (findings[0]?.condition ?? "a clean review"),
    () => {
      const f = start(findings);
      settled(f);
      assert.equal(callCount(f, "repair"), 0);
    },
  );
}

for (const waiting of [false, true]) {
  test(
    "mandatory repair excludes optional work while pending = " + waiting,
    () => {
      const f = start(
        waiting ? [regression, pending, improvement, assumption] : [regression],
        broken,
      );
      assert.deepEqual(
        lastReview(f).required.map((item) => item.key),
        ["1-self-1"],
      );
      const prompt = dispatch(f, fixed);
      assert.ok(prompt.includes(regression.condition));
      for (const other of [pending, improvement, assumption])
        assert.ok(!prompt.includes(other.action));
      fakeReviewer(f, CLEAN);
      reviewOut(f);
      if (!waiting) return settled(f);
      assertStopped(runLaunch(f), "review-pending");
      assertStopped(publishable(f), "review-pending");
      assert.equal(callCount(f, "repair"), 1);
    },
  );
}

test("a pending question blocks an independent improvement until answered", () => {
  const f = start([pending, improvement]);
  const calls = logLines(f, "calls");
  fakeRepairer(f, REPAIR_REPLY);
  assertStopped(runLaunch(f), "review-pending");
  assert.equal(callCount(f, "repair"), 0);
  assert.deepEqual(logLines(f, "calls"), calls);
  assert.equal(lastReview(f).verdict, "rejected");
  assertStopped(publishable(f), "review-pending");
  assertSucceeded(
    decideFinding(f, "1-self-1", "waive", "only finite integers are covered"),
  );
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("fresh", [pending, improvement]) },
  });
  reviewOut(f);
  const prompt = dispatch(f, simpler);
  assert.ok(prompt.includes(improvement.action));
  assert.ok(!prompt.includes(pending.action));
});

for (const amended of [false, true]) {
  test(
    "try the redundant guard once and gate the resulting tree, amend = " +
      amended,
    () => {
      const f = start([improvement, assumption]);
      if (amended) amend(f);
      assert.deepEqual(lastReview(f).required, []);
      const prompt = dispatch(f, simpler);
      assert.ok(prompt.includes(improvement.action));
      assert.ok(!prompt.includes(assumption.action));
      assertStopped(publishable(f), "not-accepted");
      assert.equal(
        logLines(f, "checked-blobs").at(-1),
        headOf(f, "HEAD:calc.ts"),
      );
      compare(f, confirmed, confirmed);
      settled(f);
      assert.equal(callCount(f, "repair"), 1);
    },
  );
}

test("a mandatory change removing the duplicate leaves no stale improvement after the answer", () => {
  const negative = "  if (n < 0) return Math.abs(n) * 2;";
  const duplicate = {
    ...improvement,
    condition: "Two consecutive negative guards",
    problem:
      "Only the first negative guard can return, with no intervening writes.",
    action: "Drop the second guard alone to preserve all current results.",
  };
  const f = start(
    [{ ...regression, location: "calc.ts:2" }, pending, duplicate],
    [signature, negative, negative, "  return n * 2;", "}"].join("\n"),
  );
  const prompt = dispatch(f, [signature, "  return n * 2;", "}"].join("\n"));
  assert.ok(!prompt.includes(duplicate.action));
  assert.ok(!prompt.includes(improvement.action));
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  assertStopped(runLaunch(f), "review-pending");
  assertSucceeded(
    decideFinding(f, "1-self-2", "waive", "only finite integers are covered"),
  );
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  settled(f);
  assert.equal(callCount(f, "repair"), 1);
});

test("mandatory work precedes comparison and survives a rejected improvement and same-tree amend", () => {
  const f = reviewedRegression();
  const first = dispatch(f, fixed);
  assert.ok(first.includes(regression.condition));
  const worktree = worktreeOf(f);
  git(worktree, "config", "user.name", "Peer");
  writeFileSync(join(worktree, "peer.txt"), "independent edit\n");
  git(worktree, "add", "peer.txt");
  git(worktree, "commit", "--amend", "--no-edit", "-q");
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self", [improvement]) } });
  reviewOut(f);
  const baseline = headOf(f, "HEAD^{tree}");
  amend(f);
  const second = dispatch(
    f,
    simpler.replace("n * 2", "n * 3"),
    vote("Product changed", false),
    vote("Wrong sign or product", false),
  );
  assert.ok(second.includes(improvement.action));

  assert.equal(headOf(f, "HEAD^{tree}"), baseline);
  assert.equal(git(worktree, "show", "HEAD:peer.txt"), "independent edit");
  assert.equal(git(worktree, "show", "HEAD:calc.ts"), fixed);
  assertStopped(publishable(f), "not-accepted");
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self", [improvement]) } });
  reviewOut(f);
  settled(f);
  assert.equal(callCount(f, "repair"), 2);
});

for (const [name, self, independent] of [
  [
    "missing independent confirmation",
    confirmed,
    "Behavior checked, reduction not verified",
  ],
  [
    "missing self confirmation",
    "Reduction checked, behavior not verified",
    confirmed,
  ],
  [
    "complexity moved",
    "Guard moved to helper, no net reduction",
    "Same number of guards across two functions",
  ],
]) {
  test("discard without retry for " + name, () => {
    const f = reviewedImprovement();
    const baseline = headOf(f, "HEAD^{tree}");
    const moved =
      simpler.replace("return n * 2;", "return times(n);") +
      "\nfunction times(n: number) { return n === 0 ? 0 : n * 2; }";
    dispatch(
      f,
      name === "complexity moved" ? moved : simpler,
      vote(self, self === confirmed),
      vote(independent, independent === confirmed),
    );
    assert.equal(headOf(f, "HEAD^{tree}"), baseline);
    assertStopped(publishable(f), "not-accepted");
    amend(f);
    fakeReviewer(f, {
      ...CLEAN,
      self: { reply: shaped("self", [improvement]) },
    });
    reviewOut(f);
    settled(f);
    assert.equal(callCount(f, "repair"), 1);
  });
}

test("an unrelated edit cannot establish removal of the guard", () => {
  const f = reviewedImprovement();
  const tree = headOf(f, "HEAD^{tree}");
  fakeRepairer(f, "echo unrelated > unrelated.txt\n" + REPAIR_REPLY);
  assertSucceeded(repair(f));

  assert.equal(headOf(f, "HEAD^{tree}"), tree);
  assert.equal(git(worktreeOf(f), "show", "HEAD:calc.ts"), fixed);
  assertStopped(publishable(f), "not-accepted");
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("again", [improvement]) },
  });
  reviewOut(f);
  settled(f);
  assert.equal(callCount(f, "repair"), 1);
  const decision = trace(f, improvement.condition, tree);
  assert.equal(decision.adopted, false);
  assert.equal(decision.resolved, false);
  assert.match(
    decision.reason,
    /unrelated|both guards remain|no simplification|No isolated change covering the targets/i,
  );
});

test("a speed claim without measurement cannot justify a more complex branch", () => {
  const f = reviewedImprovement();
  const tree = headOf(f, "HEAD^{tree}");

  const claim =
    "Same behavior. The number of branches is unchanged, assumed faster for 1. No measurements.";
  const unmeasured = vote(claim, true, { performance: true });
  dispatch(
    f,
    simpler.replace("return n * 2;", "if (n === 1) return 2; return n * 2;"),
    unmeasured,
    unmeasured,
  );
  assert.equal(headOf(f, "HEAD^{tree}"), tree);
});

test("a changed tree cannot reuse the old improvement after an amend", () => {
  const f = reviewedImprovement();
  const old = headOf(f, "HEAD^{tree}");
  const worktree = worktreeOf(f);
  writeFileSync(join(worktree, "calc.ts"), simpler + "\n");
  git(worktree, "add", "calc.ts");
  git(worktree, "commit", "--amend", "--no-edit", "-q");
  const current = headOf(f, "HEAD^{tree}");
  assert.notEqual(current, old);
  fakeRepairer(f, REPAIR_REPLY);
  assert.notEqual(repair(f).status, 0);
  assert.equal(callCount(f, "repair"), 0);
  assert.equal(headOf(f, "HEAD^{tree}"), current);
  compare(
    f,
    confirmed,
    "One redundant test removed. Both zero and nonzero paths keep their results.",
  );
  assert.equal(callCount(f, "repair"), 0);
});

test("interrupted improvement with an overlapping peer edit stops without overwriting it", () => {
  const f = reviewedImprovement();
  fakeRepairer(f, edit(simpler) + "exit 3\n");
  assert.notEqual(runLaunch(f).status, 0);
  assert.equal(callCount(f, "repair"), 1);
  const file = join(worktreeOf(f), "calc.ts");
  const peer =
    simpler.replace("if (n === 0) return 0;", "if (!n) return n;") + "\n";
  writeFileSync(file, peer);
  fakeRepairer(f, edit(fixed) + REPAIR_REPLY);
  assert.notEqual(repair(f).status, 0);
  assert.equal(readFileSync(file, "utf8"), peer);
  assert.equal(callCount(f, "repair"), 1);
  assert.notEqual(publishable(f).status, 0);
});

for (const mixed of [false, true]) {
  test(
    "run completes improvement through ordinary repair, mandatory = " + mixed,
    async () => {
      const { fakeRounds, roundCalls } = await import("./_launch-fixture.ts");
      const f = mixed ? reviewedRegression() : reviewedImprovement();
      const turn = (source: string) => ({
        files: { "calc.ts": source + "\n" },
        reply: {
          session_id: "s-1",
          result: "repaired",
          total_cost_usd: 0.7,
          duration_ms: 900,
        },
      });
      const final = (session: string) => ({
        reply: {
          ...shaped(session),
          structured_output: { findings: [], verified: confirmed },
        },
      });
      fakeRounds(f, {
        repair: mixed ? [turn(fixed), turn(simpler)] : [turn(simpler)],
        self: [
          ...(mixed ? [{ reply: shaped("self", [improvement]) }] : []),
          trialReply("self"),
          final("self"),
        ],
        independent: [
          ...(mixed ? [CLEAN.independent] : []),
          trialReply("independent"),
          final("independent"),
        ],
      });
      assertSucceeded(runLaunch(f));
      const requests = () =>
        roundCalls(f).filter((item) => item.role === "repair").length;
      assert.equal(requests(), mixed ? 2 : 1);
      const input = (index: number) =>
        readFileSync(join(f.logs, "repair-" + index + "-stdin"), "utf8");
      if (mixed) {
        assert.ok(input(0).includes(regression.condition));
        assert.ok(!input(0).includes(improvement.action));
      }
      assert.ok(input(Number(mixed)).includes(improvement.action));
      assert.equal(git(worktreeOf(f), "show", "HEAD:calc.ts"), simpler);
      settled(f);
      assert.equal(requests(), mixed ? 2 : 1);
      assertSucceeded(publishable(f));
    },
  );
}

for (const selfMissing of [true, false]) {
  test(
    "both reviews must verify both properties, self missing reduction = " +
      selfMissing,
    () => {
      const f = reviewedImprovement();
      const baseline = headOf(f, "HEAD^{tree}");
      dispatch(
        f,
        simpler,
        selfMissing
          ? vote("Same behavior, reduction unverified", false)
          : vote(),
        selfMissing
          ? vote()
          : vote("One fewer guard, behavior unverified", false),
      );
      assert.equal(headOf(f, "HEAD^{tree}"), baseline);
      assertStopped(publishable(f), "not-accepted");
      fakeReviewer(f, {
        ...CLEAN,
        independent: {
          reply: shaped("other", [
            {
              ...improvement,
              action:
                "Drop the repeated zero check. Both return paths remain identical.",
            },
          ]),
        },
      });
      reviewOut(f);
      settled(f);
      assert.equal(callCount(f, "repair"), 1);
      assertSucceeded(publishable(f));
    },
  );
}

const peerAmend = (f: Fixture) => `(
  cd "${worktreeOf(f)}" && echo "later edit" > peer.txt &&
  git add peer.txt && git -c user.name=Peer commit --amend --no-edit -q
) || exit 1`;

test("rejection preserves a separate edit made after the improvement started", () => {
  const f = reviewedAfterRepair();
  const worktree = worktreeOf(f);
  dispatch(
    f,
    simpler,
    vote(),
    vote("Reduction checked, behavior unverified", false),
    peerAmend(f),
  );

  assert.equal(git(worktree, "show", "HEAD:calc.ts"), fixed);
  assert.equal(git(worktree, "show", "HEAD:peer.txt"), "later edit");
  assert.equal(
    readFileSync(join(worktree, "peer.txt"), "utf8"),
    "later edit\n",
  );
});

test("failed independent review blocks publication until both reviews succeed", async () => {
  const { review } = await import("./_launch-fixture.ts");
  const f = reviewedImprovement();
  dispatch(f, simpler);
  fakeReviewer(f, {
    self: {
      reply: {
        ...shaped("self"),
        structured_output: { findings: [], verified: confirmed },
      },
    },
    independent: { exit: 3 },
  });
  assert.notEqual(review(f).status, 0);
  assert.notEqual(lastReview(f).tree, headOf(f, "HEAD^{tree}"));
  assert.notEqual(publishable(f).status, 0);
  compare(f, confirmed, confirmed);
  settled(f);
  assertSucceeded(publishable(f));
});

for (const sameFunction of [true, false]) {
  test("unchanged duplicate within changed function = " + sameFunction, () => {
    const f = fixture();
    fakeGh(f, { ...ISSUE_REPLY, body: "## 範囲\n- " + quote });
    const before = sameFunction
      ? fixed
      : fixed.replace("double", "other") +
        "\n\n" +
        signature +
        "\n  return n * 2;\n}";
    const after = before.slice(0, before.lastIndexOf("n * 2")) + "n + n;\n}";
    commitFile(f.repo, "calc.ts", before + "\n");
    git(f.repo, "push", "-q", "origin", "main");
    assertSucceeded(prepare(f));
    fakeClaude(f, edit(after) + SESSION_REPLY);
    assertSucceeded(implementAt(f));
    const candidate = {
      ...improvement,
      condition:
        (sameFunction ? "double" : "other") + " repeats the zero guard",
      action:
        "Remove the second guard. Zero still returns zero and the nonzero expression stays unchanged.",
    };
    nominate(f, [candidate]);
    fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self", [candidate]) } });
    reviewOut(f);
    if (sameFunction) {
      assert.ok(
        dispatch(f, after.replace("  if (n === 0) return 0;\n", "")).includes(
          candidate.action,
        ),
      );
    } else {
      assert.equal(lastReview(f).verdict, "accepted");
      assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
      assert.equal(callCount(f, "repair"), 0);
    }
  });
}

const branch = {
  ...improvement,
  condition: "Both arms compute n * 2",
  problem: "The sign test has identical outcomes and no side effects.",
  action: "Remove the sign branch and return the same product for either sign.",
};
const branched = simpler.replace(
  "return n * 2;",
  "if (n < 0) return n * 2; return n * 2;",
);

for (const [candidate, body] of [
  [branch, branched],
  [
    {
      ...improvement,
      condition: "Both sign paths assign result",
      problem:
        "Two assignments write the same local product with no intervening reads.",
      action:
        "Initialize result once to n * 2. Each sign still returns the same product.",
    },
    simpler.replace(
      "return n * 2;",
      "let result; if (n < 0) result = n * 2; else result = n * 2; return result;",
    ),
  ],
  [
    {
      ...improvement,
      condition: "double creates a one-use identity closure",
      problem: "The local identity wrapper only forwards its argument.",
      action: "Inline the identity call. All products are returned unchanged.",
    },
    simpler.replace(
      "return n * 2;",
      "const id = (x: number) => x; return id(n * 2);",
    ),
  ],
  [
    {
      ...improvement,
      condition: "double unpacks a private product tuple",
      problem:
        "The sole caller knows the tuple index; only the product is needed.",
      action:
        "Return the scalar product directly and remove tuple indexing. The same product reaches the caller.",
    },
    simpler.replace(
      "return n * 2;",
      "const product = () => [n * 2]; return product()[0];",
    ),
  ],
] as const) {
  test("select improvement when " + candidate.condition, () => {
    const f = start([candidate], body);
    assert.ok(dispatch(f, simpler).includes(candidate.action));
  });
}

test("only the current candidate survives answering after an independent fix", () => {
  const f = start([regression, pending, improvement], broken);
  const prompt = dispatch(f, fixed);
  assert.ok(!prompt.includes(improvement.action));
  nominate(f, [branch]);
  const dir = worktreeOf(f);
  writeFileSync(join(dir, "calc.ts"), branched + "\n");
  git(dir, "add", "calc.ts");
  git(dir, "-c", "user.name=Peer", "commit", "--amend", "--no-edit", "-q");
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self", [branch]) } });
  reviewOut(f);
  assertStopped(runLaunch(f), "review-pending");
  assert.equal(callCount(f, "repair"), 1);
  assertSucceeded(
    decideFinding(f, "1-self-2", "waive", "only finite integers are covered"),
  );
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("fresh", [branch]) } });
  reviewOut(f);
  const latest = dispatch(f, simpler);
  assert.ok(latest.includes(branch.action));
  assert.ok(!latest.includes(improvement.action));
});

test("a waived duplicate stays excluded alongside another improvement", () => {
  const source = branched.replace(
    simpler.split("\n")[1],
    fixed.split("\n").slice(1, 3).join("\n"),
  );
  const disputed = {
    ...improvement,
    quote,
    evidence: {
      occurrence: "calc.ts",
      expected: "one guard",
      observed: "two guards",
      impact: "duplicate comparison",
    },
  };
  const f = start([disputed], source);
  assertStopped(runLaunch(f), "review-pending");
  assertSucceeded(
    decideFinding(
      f,
      "1-self-1",
      "waive",
      "The repeated guard is intentional and does not change results",
    ),
  );
  nominate(f, [branch]);
  fakeReviewer(f, {
    ...CLEAN,
    independent: {
      reply: shaped("other", [disputed, { ...branch, location: "calc.ts:4" }]),
    },
  });
  reviewOut(f);
  const prompt = dispatch(f, fixed);
  assert.ok(!prompt.includes(disputed.action));
  assert.ok(prompt.includes(branch.action));
  assert.equal(
    readFileSync(join(worktreeOf(f), "calc.ts"), "utf8"),
    fixed + "\n",
  );
});

for (const unresolved of [true, false]) {
  test(
    "exchange evidence once on a regression in the improvement, unresolved = " +
      unresolved,
    () => {
      const { f } = reconsiderGuardRemoval(unresolved, true);
      if (unresolved) assertStopped(runLaunch(f), "review-pending");
      else assert.equal(git(worktreeOf(f), "show", "HEAD:calc.ts"), fixed);
    },
  );
}

test("a failed check on restoration blocks acceptance until checked again", async () => {
  const f = reviewedImprovement();
  const baseline = headOf(f, "HEAD:calc.ts");
  trialAgent(f, simpler, vote(), vote("No reduction verified", false));
  const file = join(f.bin, "bun");
  const original = readFileSync(file, "utf8");
  const count = logLines(f, "checked-blobs").length;
  writeCommand(
    file,
    `#!/bin/sh
if [ "$(git hash-object calc.ts)" = "${baseline}" ]; then
  case "$*" in *check:feedback*) echo failed >> "$LOGS/restored"; exit 3;; esac
fi
${original}`,
  );
  assertStopped(repair(f), "check-failed");
  assert.ok(logLines(f, "restored").length > 0);
  assert.notEqual(publishable(f).status, 0);
  writeCommand(file, original);
  fakeRounds(f, {
    continue: [{ reply: { session_id: "s-1", result: "checked" } }],
    self: [CLEAN.self],
    independent: [CLEAN.independent],
  });
  assertSucceeded(runLaunch(f));
  assert.ok(logLines(f, "checked-blobs").length > count);
  assert.equal(headOf(f, "HEAD:calc.ts"), baseline);
  settled(f);
});

const products = testProof(
  "products.test.ts",
  [
    'test("local one", () => expect(double(1)).toBe(2));',
    'test("ordinary products", () => { for (const n of [-2, -1, -0, 0, 3, Number.MAX_SAFE_INTEGER]) expect(double(n)).toBe(n * 2); });',
  ].join("\n"),
);
const slow = [
  signature,
  "  const products = Array.from({ length: 2048 }, () => n * 2);",
  "  return products[0];",
  "}",
].join("\n");
const fast = [
  signature,
  "  if (n === 1) return 2;",
  "  return n * 2;",
  "}",
].join("\n");

async function measure(f: Fixture, repetitions: number, dir = worktreeOf(f)) {
  const file = join(dir, "calc.ts");
  const blob = git(dir, "hash-object", file);
  const { double } = await import(file + "?blob=" + blob);
  const inputs = [1, 1, 1, 1, 1, -2, 0, 3];
  for (const n of [...inputs, -0, -1, Number.MAX_SAFE_INTEGER])
    assert.equal(double(n), n * 2);
  let sum = 0;
  const begin = performance.now();
  for (let i = 0; i < repetitions; i++)
    for (const n of inputs) sum += double(n);
  const ms = performance.now() - begin;
  assert.equal(sum, repetitions * 12);
  return { blob, inputs, repetitions, ms };
}

function checkProducts(f: Fixture) {
  const cwd = worktreeOf(f);
  const file = join(cwd, "calc.ts");
  const source = readFileSync(file, "utf8");
  assert.equal(source, fast + "\n");
  const check = () =>
    spawnSync(process.execPath, ["test", "./products.test.ts"], {
      cwd,
      encoding: "utf8",
    });
  const clean = check();
  assert.equal(clean.status, 0, clean.stderr);
  try {
    for (const [from, to, name] of [
      ["return 2;", "return 3;", "local one"],
      ["n * 2", "n * 3", "ordinary products"],
    ]) {
      writeFileSync(file, source.replace(from, to));
      const result = check();
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes("(fail) " + name), result.stderr);
    }
  } finally {
    writeFileSync(file, source);
  }
  assert.equal(check().status, 0);
  assert.equal(git(cwd, "status", "--porcelain"), "");
}

test("real workload and product fault controls on the base launcher", async () => {
  const seven = {
    ...regression,
    location: "calc.ts:3",
    condition: "double(7)",
    problem: "incorrect product for seven",
    action: "restore doubling seven",
    evidence: {
      occurrence: "calc.ts",
      expected: "14",
      observed: "13",
      impact: "wrong product",
    },
    proof: testProof(
      "seven.test.ts",
      'test("seven", () => expect(double(7)).toBe(14));',
    ),
  };
  const f = start(
    [seven],
    slow.replace("return products[0]", "return n === 7 ? 13 : products[0]"),
    true,
  );
  const before = await measure(f, 400);
  assert.ok(dispatch(f, fast).includes(seven.condition));
  const after = await measure(f, 400);
  checkProducts(f);
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  settled(f);
  assert.ok(before.ms > after.ms);
  console.log(JSON.stringify({ before, after }));
});

for (const comparable of [true, false]) {
  test(
    "performance evidence from measured products, matching inputs = " +
      comparable,
    async () => {
      const candidate = {
        ...improvement,
        location: "calc.ts:2",
        condition: "Every call allocates 2048 equal products",
        problem:
          "Only the first product is read. Check latency for a workload dominated by ones.",
        action:
          "Specialize one and compute other products directly. Keep the same signed products.",
      };
      const f = start([candidate], slow, true);
      const baseline = headOf(f, "HEAD^{tree}");
      const before = await measure(f, 400);
      const trial = await interruptReview(f, fast);
      const after = await measure(f, comparable ? 400 : 40, trial.dir);
      if (comparable) assert.ok(before.ms > after.ms);
      const data = { runtime: process.version, before, after };
      const evidence = JSON.stringify(data);
      const result =
        "Signed products verified. Local special case adds complexity. Sole adoption reason is elapsed time in the same process. " +
        evidence;
      const measured = vote(result, comparable, {
        performance: true,
        before: String(before.ms),
        after: String(after.ms),
        conditions: evidence,
        gaps: comparable ? [] : ["different repetitions"],
      });
      fakeRounds(f, {
        self: [trialReply("self", measured)],
        independent: [trialReply("independent", measured)],
      });
      assertSucceeded(repair(f));
      assert.equal(
        git(worktreeOf(f), "show", "HEAD:calc.ts"),
        comparable ? fast : slow,
      );
      assert.notEqual(publishable(f).status, 0);
      fakeReviewer(f, CLEAN);
      reviewOut(f);
      settled(f);
      if (comparable) checkProducts(f);
      const decision = trace(f, candidate.condition, baseline);
      assert.equal(decision.adopted, comparable);
      assert.deepEqual(decision.measurement, data);
      if (comparable) assert.match(decision.reason, /elapsed|latency|faster/i);
      else
        assert.match(
          decision.reason + " " + decision.missing,
          /repetitions|iterations|400.*40/i,
        );
    },
  );
}

test("both reviewers receive the functional base and the post-repair comparison", async () => {
  const { baseOf } = await import("./_launch-fixture.ts");
  const f = reviewedAfterRepair();
  const baseline = [
    headOf(f),
    headOf(f, "HEAD^{tree}"),
    headOf(f, "HEAD:calc.ts"),
    fixed,
    JSON.stringify(fixed).slice(1, -1),
  ];
  dispatch(f, simpler);
  compare(f, confirmed, confirmed);
  for (const side of ["self", "independent"]) {
    const stdin = readFileSync(join(f.logs, "trial-" + side), "utf8");
    const cwd = JSON.parse(launchFile(f)).repairs.at(-1).trial.dir;
    assert.ok(stdin.includes(quote));
    assert.ok(stdin.includes(baseOf(f)));
    assert.ok(
      baseline.some((ref) => stdin.includes(ref)),
      side,
    );
    assert.equal(readFileSync(join(cwd, "calc.ts"), "utf8"), simpler + "\n");
  }
});

async function interruptReview(f: Fixture, source: string) {
  fakeClaude(
    f,
    `case "$TACK_LAUNCH_SIDE" in
    self|independent) echo $$ >> "$LOGS/trial-waiting"; exec sleep 60;;
    *) echo call >> "$LOGS/repair-calls"
    ${edit(source)}
    ${REPAIR_REPLY} ;;
  esac`,
  );
  const ended = await signalWhileCommandWaits(
    f,
    { action: "repair", worktree: worktreeOf(f) },
    "trial-waiting",
    2,
  );
  assert.equal(ended.code, 143);
  assert.deepEqual(ended.survivors, []);
  const trial = JSON.parse(launchFile(f)).trial;
  assert.equal(readFileSync(join(trial.dir, "calc.ts"), "utf8"), source + "\n");
  assert.equal(trial.before, headOf(f, "HEAD^{tree}"));
  assert.notEqual(publishable(f).status, 0);
  return trial;
}

for (const conflict of [false, true]) {
  test(
    "resume an interrupted edit through run, overlapping change = " + conflict,
    async () => {
      const { fakeRounds, roundCalls, launchFile } =
        await import("./_launch-fixture.ts");
      const f = reviewedImprovement();
      const file = join(worktreeOf(f), "calc.ts");
      const baseline = headOf(f, "HEAD^{tree}");
      const before = launchFile(f);
      await interruptReview(f, simpler);
      assert.equal(callCount(f, "repair"), 1);
      assert.equal(readFileSync(file, "utf8"), fixed + "\n");
      assert.notEqual(launchFile(f), before);
      const peer =
        simpler.replace("if (n === 0)", "if (Object.is(n, 0))") + "\n";
      if (conflict) writeFileSync(file, peer);
      const side = (session: string) => ({
        reply: {
          ...shaped(session),
          structured_output: {
            findings: [],
            verified: "Reduction only; behavior unverified",
          },
        },
      });
      fakeRounds(f, {
        self: [side("self"), CLEAN.self],
        independent: [side("independent"), CLEAN.independent],
      });
      const resumed = runLaunch(f);
      if (conflict) {
        assert.notEqual(resumed.status, 0);
        const stop = outputOf(resumed);
        assert.equal(stop.ok, false);
        const explanation = stop.reason + " " + stop.detail;
        assert.match(
          explanation,
          /overlap|cannot separate|inseparable|conflict|分離でき|競合/i,
        );
        assert.match(explanation, /calc\.ts|improvement|optional edit|改善/i);
        assert.equal(readFileSync(file, "utf8"), peer);
        assert.ok(JSON.parse(launchFile(f)).trial);
        assert.notEqual(publishable(f).status, 0);
      } else {
        assertSucceeded(resumed);
        assert.equal(headOf(f, "HEAD^{tree}"), baseline);
        assert.equal(readFileSync(file, "utf8"), fixed + "\n");
        settled(f);
      }
      assert.equal(
        roundCalls(f).filter((item) => item.role === "repair").length,
        0,
      );
    },
  );
}

function trace(f: Fixture, condition: string, baseline: string) {
  const trials = JSON.parse(launchFile(f)).repairs.map(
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

test("reopening distinguishes retained and reverted changes to the same function", () => {
  const both = fixed.replace(
    "return n * 2;",
    "if (n < 0) return n * 2; return n * 2;",
  );
  const f = start([improvement], both);
  const first = headOf(f, "HEAD^{tree}");
  assert.ok(dispatch(f, branched).includes(improvement.action));
  nominate(f, [branch]);
  const kept =
    "Removed one duplicate zero guard. Both sign paths and zero retain their results.";
  compare(f, kept, kept, [branch]);
  const second = headOf(f, "HEAD^{tree}");
  assert.notEqual(first, second);
  assert.ok(
    dispatch(
      f,
      simpler,
      vote("Both arms returned the same product. One sign branch removed."),
      vote("Sign branch removed, negative behavior unverified", false),
    ).includes(branch.action),
  );
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  settled(f);
  assert.equal(headOf(f, "HEAD^{tree}"), second);
  assert.equal(git(worktreeOf(f), "show", "HEAD:calc.ts"), branched);
  assert.equal(
    git(worktreeOf(f), "diff", "--name-only", first, second),
    "calc.ts",
  );
  const retained = trace(f, improvement.condition, first);
  const rejected = trace(f, branch.condition, second);
  assert.equal(retained.adopted, true);
  assert.equal(retained.resolved, true);
  assert.match(retained.reason, /zero guard/i);
  assert.deepEqual(retained.missing, []);
  assert.equal(rejected.adopted, false);
  assert.equal(rejected.resolved, false);
  assert.match(rejected.reason, /unverified|missing|insufficient/i);
  assert.match(rejected.missing.join(" "), /negative/i);
  assert.equal(callCount(f, "repair"), 2);
});

for (const interrupted of [false, true]) {
  test(
    "post-mandatory comparison survives amend and restart, interrupted = " +
      interrupted,
    async () => {
      const { fakeRounds, roundCalls, baseOf } =
        await import("./_launch-fixture.ts");
      const f = reviewedAfterRepair();
      const baseline = headOf(f, "HEAD^{tree}");
      assert.equal(lastReview(f).tree, baseline);
      const commit = headOf(f);
      amend(f);
      const refs = [baseline, commit, headOf(f)];
      const dir = worktreeOf(f);
      assert.equal(git(dir, "show", baseline + ":calc.ts"), fixed);
      if (interrupted) {
        await interruptReview(f, simpler);
        assert.equal(readFileSync(join(dir, "calc.ts"), "utf8"), fixed + "\n");
        assert.equal(callCount(f, "repair"), 2);
        assert.equal(lastReview(f).tree, baseline);
        assert.equal(git(dir, "show", lastReview(f).tree + ":calc.ts"), fixed);
      } else
        trialAgent(
          f,
          simpler,
          vote(),
          vote("Negative behavior unverified", false),
        );
      if (!interrupted) assertSucceeded(repair(f));
      const side = (session: string) =>
        trialReply(session, vote("Negative behavior unverified", false));
      fakeRounds(f, {
        self: [...(interrupted ? [side("self")] : []), CLEAN.self],
        independent: [
          ...(interrupted ? [side("independent")] : []),
          CLEAN.independent,
        ],
      });
      assertSucceeded(runLaunch(f));
      assert.equal(
        roundCalls(f).filter((item) => item.role === "repair").length,
        0,
      );
      for (const role of ["self", "independent"]) {
        const input = readFileSync(
          join(f.logs, interrupted ? role + "-0-stdin" : "trial-" + role),
          "utf8",
        );
        assert.ok(input.includes(quote) && input.includes(baseOf(f)));
        assert.ok(
          refs.some(
            (ref) =>
              input.includes(ref) && headOf(f, ref + "^{tree}") === baseline,
          ) ||
            input.includes(fixed) ||
            input.includes(JSON.stringify(fixed).slice(1, -1)),
          role,
        );
      }
      assert.equal(headOf(f, "HEAD^{tree}"), baseline);
      settled(f);
      const decision = trace(f, improvement.condition, baseline);
      assert.equal(decision.adopted, false);
      assert.match(decision.missing.join(" "), /negative/i);
    },
  );
}

const signed = testProof(
  "signed.test.ts",
  'test("signed", () => expect(double(-1)).toBe(-2));',
);

function signedResult(f: Fixture, tree: string, repo = worktreeOf(f)) {
  const cwd = f.logs;
  const source = git(repo, "show", tree + ":calc.ts");
  writeFileSync(join(cwd, "calc.ts"), source + "\n");
  assert.equal(
    git(worktreeOf(f), "hash-object", join(cwd, "calc.ts")),
    git(repo, "rev-parse", tree + ":calc.ts"),
  );
  writeFileSync(join(cwd, signed.path), signed.content);
  const result = spawnSync(process.execPath, ["test", "./" + signed.path], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, CLAUDECODE: undefined, AI_AGENT: undefined },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /\(pass\) signed/);
  return {
    tree,
    proof: signed.path,
    result: result.stderr.match(/\(pass\) signed/)![0],
  };
}

test("signed evidence detects the actual broken tree and passes after mandatory repair", () => {
  const f = start([regression], broken);
  assert.throws(
    () => signedResult(f, headOf(f, "HEAD^{tree}")),
    /\(fail\) signed/,
  );
  dispatch(f, fixed);
  signedResult(f, headOf(f, "HEAD^{tree}"));
});

for (const includeProposal of [false, true]) {
  test(
    includeProposal
      ? "new behavior evidence permits reassessment after an inconclusive comparison"
      : "a signed result on the restored baseline alone does not verify the rejected proposal",
    () => {
      const f = reviewedImprovement();
      const baseline = headOf(f, "HEAD^{tree}");
      dispatch(f, simpler, vote(), vote("Negative path unverified", false));
      const previous = JSON.parse(launchFile(f)).repairs.at(-1).trial;
      const proposal = previous.after;
      assert.equal(headOf(f, "HEAD^{tree}"), baseline);
      assert.equal(git(worktreeOf(f), "show", "HEAD:calc.ts"), fixed);
      const results = [signedResult(f, baseline)];
      if (includeProposal)
        results.push(signedResult(f, proposal, previous.dir));
      const fresh = {
        ...improvement,
        proof: signed,
        problem:
          improvement.problem +
          " Measured double(-1) against -2 on these trees only: " +
          JSON.stringify(results),
      };
      if (includeProposal) nominate(f, [fresh]);
      fakeReviewer(f, {
        ...CLEAN,
        independent: { reply: shaped("fresh", [fresh]) },
      });
      reviewOut(f);
      if (!includeProposal) {
        settled(f);
        assert.equal(callCount(f, "repair"), 1);
        assert.equal(headOf(f, "HEAD^{tree}"), baseline);
        const decision = trace(f, improvement.condition, baseline);
        assert.equal(decision.adopted, false);
        assert.match(decision.missing.join(" "), /negative/i);
        return;
      }
      const { fakeRounds, roundCalls } =
        require("./_launch-fixture.ts") as typeof import("./_launch-fixture.ts");
      const reviewed = (session: string) => ({
        reply: {
          ...shaped(session),
          structured_output: { findings: [], verified: confirmed },
        },
      });
      fakeRounds(f, {
        repair: [
          {
            files: { "calc.ts": simpler + "\n" },
            reply: {
              session_id: "s-1",
              result: "repaired",
              total_cost_usd: 0.7,
              duration_ms: 900,
            },
          },
        ],
        self: [trialReply("self"), reviewed("self")],
        independent: [trialReply("independent"), reviewed("independent")],
      });
      assertSucceeded(runLaunch(f));
      const attempts = roundCalls(f).filter(
        (item) => item.role === "repair",
      ).length;
      assert.ok(attempts <= 1);
      const decision = trace(f, improvement.condition, baseline);
      assert.match(
        decision.reconsideredBecause ?? "",
        /negative|signed.test.ts|double\(-1\)/i,
      );
      if (attempts) {
        const prompt = readFileSync(join(f.logs, "repair-0-stdin"), "utf8");
        assert.ok(prompt.includes(improvement.action));
        assert.ok(
          prompt.includes(proposal) || prompt.includes("signed.test.ts"),
        );
        for (const role of ["self", "independent"])
          assert.ok(roundCalls(f).some((item) => item.role === role));
      }
      assert.equal(
        headOf(f, "HEAD^{tree}"),
        decision.adopted ? proposal : baseline,
      );
      if (decision.adopted) {
        assert.equal(attempts, 1);
        signedResult(f, proposal);
        assert.deepEqual(decision.missing, []);
      }
      settled(f);
    },
  );
}

test("pending dependency blocks one mandatory repair alongside a separate fix and improvement", () => {
  const seven = {
    ...regression,
    condition: "double(7)",
    problem: "seven returns thirteen",
    action: "restore fourteen",
    evidence: {
      occurrence: "calc.ts",
      expected: "14",
      observed: "13",
      impact: "wrong product",
    },
    proof: testProof(
      "seven.test.ts",
      'test("seven", () => expect(double(7)).toBe(14));',
    ),
  };
  const f = start(
    [],
    broken.replace(
      "return Math.abs",
      "if (n === 7) return 13; return Math.abs",
    ),
  );
  nominate(f, [improvement]);
  const dependency = { depends_on: ["2-self-2"] };
  const answers = join(f.logs, "assessment.json");
  writeFileSync(
    answers,
    JSON.stringify({ initial: { self: dependency, independent: dependency } }),
  );
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("self", [regression, pending, seven, improvement]) },
  });
  reviewOut(f);
  const first = dispatch(f, broken);
  assert.ok(first.includes(seven.condition));
  for (const item of [regression, pending, improvement])
    assert.ok(!first.includes(item.action));
  writeFileSync(answers, "{}");
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  assert.notEqual(lastReview(f).verdict, "accepted");
  assertStopped(runLaunch(f), "review-pending");
  assert.notEqual(publishable(f).status, 0);
  assert.equal(callCount(f, "repair"), 1);
  assertSucceeded(
    decideFinding(f, "2-self-2", "waive", "only finite integers are covered"),
  );
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("fresh", [improvement]) },
  });
  reviewOut(f);
  const second = dispatch(f, fixed);
  assert.ok(second.includes(regression.condition));
  for (const item of [seven, pending, improvement])
    assert.ok(!second.includes(item.action));
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("latest", [improvement]) },
  });
  reviewOut(f);
  const last = dispatch(f, simpler);
  assert.ok(last.includes(improvement.action));
  for (const item of [seven, pending, regression])
    assert.ok(!last.includes(item.action));
});

for (const split of [false, true]) {
  test(
    "opposed compatibility judgments on guard removal remain split = " + split,
    () => {
      const { f, baseline } = reconsiderGuardRemoval(split);
      assert.notEqual(publishable(f).status, 0);
      if (split) assertStopped(runLaunch(f), "review-pending");
      else {
        assert.equal(headOf(f, "HEAD^{tree}"), baseline);
        assert.equal(trace(f, improvement.condition, baseline).adopted, false);
      }
    },
  );
}

test("publication waits for checks and both reviews of the restored tree including the peer edit", () => {
  const f = reviewedAfterRepair();
  const dir = worktreeOf(f);
  const bun = join(f.bin, "bun");
  const original = readFileSync(bun, "utf8");
  writeCommand(
    bun,
    `#!/bin/sh
case "$*" in
  *check:feedback*)
    if test -f peer.txt; then
      (git hash-object calc.ts && git hash-object peer.txt) >> "$LOGS/checked-pair"
    fi;;
esac
${original}`,
  );
  dispatch(
    f,
    simpler,
    vote(),
    vote("Reduction checked, behavior unverified", false),
    peerAmend(f),
  );
  assert.notEqual(publishable(f).status, 0);

  assert.equal(git(dir, "show", "HEAD:calc.ts"), fixed);
  assert.equal(git(dir, "show", "HEAD:peer.txt"), "later edit");
  const final = headOf(f, "HEAD^{tree}");
  assert.notEqual(publishable(f).status, 0);
  const counts = ["self", "independent"].map(
    (role) => logLines(f, "calls").filter((line) => line === role).length,
  );
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  assert.equal(lastReview(f).tree, final);
  assert.equal(headOf(f, "HEAD^{tree}"), final);
  for (const [index, role] of ["self", "independent"].entries())
    assert.ok(
      logLines(f, "calls").filter((line) => line === role).length >
        counts[index],
    );
  assert.deepEqual(logLines(f, "checked-pair").slice(-2), [
    headOf(f, "HEAD:calc.ts"),
    headOf(f, "HEAD:peer.txt"),
  ]);
  settled(f);
  assertSucceeded(publishable(f));
});

function reconsiderGuardRemoval(split: boolean, withProof = false) {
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
  assert.notEqual(publishable(f).status, 0);
  return { f, baseline, objection };
}

test("resolved incompatibility permits publication after rollback checks and both reviews without a human answer", () => {
  const { f, baseline } = reconsiderGuardRemoval(false);
  assert.equal(headOf(f, "HEAD^{tree}"), baseline);
  assert.notEqual(publishable(f).status, 0);
  writeFileSync(join(f.logs, "assessment.json"), "{}");
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  assert.equal(lastReview(f).tree, baseline);
  settled(f);
  assertSucceeded(publishable(f));
  assert.equal(
    roundCalls(f).filter((call) => call.role === "repair").length,
    1,
  );
});

test("unresolved incompatibility exposes the disputed input and a question for the user", () => {
  const { f, objection } = reconsiderGuardRemoval(true);
  const stopped = assertStopped(runLaunch(f), "review-pending");
  const detail = String(stopped.detail);
  assert.ok(detail.includes(objection.problem));
  assert.ok(detail.includes(objection.condition));
  assert.match(detail, /[?？]/);
  assert.equal((stopped.next as { action: string }).action, "ask");
  assertStopped(publishable(f), "review-pending");
  const [pending] = stopped.pending as { key: string }[];
  assertSucceeded(
    decideFinding(f, pending.key, "require", "Negative inputs are covered"),
  );
  assertSucceeded(repair(f));
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  settled(f);
  assertSucceeded(publishable(f));
});
