import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertSucceeded,
  assertStopped,
  callCount,
  CLEAN,
  fakeClaude,
  fakeReviewer,
  type Fixture,
  git,
  headOf,
  lastReview,
  publishable,
  repair,
  REPAIR_REPLY,
  reviewOut,
  runLaunch,
  fakeRounds,
  replayFixture,
  signalWhileCommandWaits,
  launchFile,
  storedLaunch,
  baseOf,
  roundCalls,
  shaped,
  testProof,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

import {
  quote,
  signature,
  fixed,
  simpler,
  edit,
  improvement,
  regression,
  nominate,
  confirmed,
  compare,
  start,
  reviewedImprovement,
  reviewedAfterRepair,
  amend,
  vote,
  trialReply,
  trialAgent,
  dispatch,
  settled,
  branch,
  branched,
  trace,
} from "./_improvement.ts";
useLaunchFixture();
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

const productCandidate = {
  ...improvement,
  location: "calc.ts:2",
  condition: "Every call allocates 2048 equal products",
  problem:
    "Only the first product is read. Check latency for a workload dominated by ones.",
  action:
    "Specialize one and compute other products directly. Keep the same signed products.",
};
const reviewedProducts = replayFixture(() =>
  start([productCandidate], slow, true),
);
for (const comparable of [true, false]) {
  test(
    "performance evidence from measured products, matching inputs = " +
      comparable,
    async () => {
      const f = reviewedProducts();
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
      assertStopped(publishable(f), "not-accepted");
      fakeReviewer(f, CLEAN);
      reviewOut(f);
      settled(f);
      if (comparable) checkProducts(f);
      const decision = trace(f, productCandidate.condition, baseline);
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

test("both reviewers receive the functional base and the post-repair comparison", () => {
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
    const cwd = storedLaunch(f).repairs.at(-1).trial.dir;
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
  assert.ok(ended.pids.length >= 2);
  const trial = storedLaunch(f).trial;
  assert.equal(readFileSync(join(trial.dir, "calc.ts"), "utf8"), source + "\n");
  assert.equal(trial.before, headOf(f, "HEAD^{tree}"));
  assertStopped(publishable(f), "not-accepted");
  return trial;
}

for (const conflict of [false, true]) {
  test(
    "resume an interrupted edit through run, overlapping change = " + conflict,
    async () => {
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
        const stop = assertStopped(resumed, "review-stale", "verify");
        const explanation = stop.reason + " " + stop.detail;
        assert.match(
          explanation,
          /overlap|cannot separate|inseparable|conflict|分離でき|競合/i,
        );
        assert.match(explanation, /calc\.ts|improvement|optional edit|改善/i);
        assert.equal(readFileSync(file, "utf8"), peer);
        assert.ok(storedLaunch(f).trial);
        assertStopped(publishable(f), "not-accepted");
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
