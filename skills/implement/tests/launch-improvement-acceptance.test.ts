import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertStopped,
  assertSucceeded,
  callCount,
  CLEAN,
  fakeRepairer,
  fakeReviewer,
  git,
  headOf,
  lastReview,
  logLines,
  publishable,
  repair,
  REPAIR_REPLY,
  reviewOut,
  runLaunch,
  fakeRounds,
  roundCalls,
  review,
  replayFixture,
  shaped,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

import {
  fixed,
  simpler,
  edit,
  improvement,
  regression,
  assumption,
  confirmed,
  compare,
  start,
  reviewedImprovement,
  reviewedRegression,
  reviewedAfterRepair,
  amend,
  vote,
  trialReply,
  trialAgent,
  dispatch,
  settled,
  peerAmend,
  trace,
  reconsiderGuardRemoval,
} from "./_improvement.ts";
useLaunchFixture();

const reviewedAssumption = replayFixture(() =>
  start([improvement, assumption]),
);
for (const amended of [false, true]) {
  test(
    "try the redundant guard once and gate the resulting tree, amend = " +
      amended,
    () => {
      const f = reviewedAssumption();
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

const moved =
  simpler.replace("return n * 2;", "return times(n);") +
  "\nfunction times(n: number) { return n === 0 ? 0 : n * 2; }";
for (const [name, self, independent, alternative] of [
  [
    "missing independent confirmation",
    vote(),
    vote("Behavior checked, reduction not verified", false),
  ],
  [
    "missing self confirmation",
    vote("Reduction checked, behavior not verified", false),
    vote(),
  ],
  [
    "complexity moved",
    vote("Guard moved to helper, no net reduction", false),
    vote("Same number of guards across two functions", false),
    moved,
  ],
] as const) {
  const reject = () => {
    const f = reviewedImprovement();
    const baseline = headOf(f, "HEAD^{tree}");
    dispatch(f, alternative ?? simpler, self, independent);
    assert.equal(headOf(f, "HEAD^{tree}"), baseline);
    assertStopped(publishable(f), "not-accepted");
    return f;
  };
  const rejected = alternative === undefined ? replayFixture(reject) : reject;
  test("discard without retry for " + name, () => {
    const f = rejected();
    amend(f);
    fakeReviewer(f, {
      ...CLEAN,
      self: { reply: shaped("self", [improvement]) },
    });
    reviewOut(f);
    settled(f);
    assert.equal(callCount(f, "repair"), 1);
  });
  if (alternative === undefined)
    test("independent renomination cannot retry after " + name, () => {
      const f = rejected();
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
  assertStopped(repair(f), "review-stale");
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
  assertStopped(runLaunch(f), "child-failed");
  assert.equal(callCount(f, "repair"), 1);
  const file = join(worktreeOf(f), "calc.ts");
  const peer =
    simpler.replace("if (n === 0) return 0;", "if (!n) return n;") + "\n";
  writeFileSync(file, peer);
  fakeRepairer(f, edit(fixed) + REPAIR_REPLY);
  assertStopped(repair(f), "child-failed");
  assert.equal(readFileSync(file, "utf8"), peer);
  assert.equal(callCount(f, "repair"), 1);
  assertStopped(publishable(f), "not-accepted");
});

for (const mixed of [false, true]) {
  test(
    "run completes improvement through ordinary repair, mandatory = " + mixed,
    () => {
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

test("failed independent review blocks publication until both reviews succeed", () => {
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
  assertStopped(review(f), "review-failed");
  assert.notEqual(lastReview(f).tree, headOf(f, "HEAD^{tree}"));
  assertStopped(publishable(f), "not-accepted");
  compare(f, confirmed, confirmed);
  settled(f);
  assertSucceeded(publishable(f));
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

test("a failed check on restoration blocks acceptance until checked again", () => {
  const f = reviewedImprovement();
  const baseline = headOf(f, "HEAD:calc.ts");
  trialAgent(f, simpler, vote(), vote("No reduction verified", false));
  const file = join(f.bin, "bun");
  const original = readFileSync(file, "utf8");
  const count = logLines(f, "checked-blobs").length;
  writeFileSync(
    file,
    `#!/bin/sh
if [ "$(git hash-object calc.ts)" = "${baseline}" ]; then
  case "$*" in *check:feedback*) echo failed >> "$LOGS/restored"; exit 3;; esac
fi
${original}`,
  );
  assertStopped(repair(f), "check-failed");
  assert.ok(logLines(f, "restored").length > 0);
  assertStopped(publishable(f), "not-accepted");
  writeFileSync(file, original);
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
