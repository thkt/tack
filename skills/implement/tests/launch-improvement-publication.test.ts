import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertStopped,
  assertSucceeded,
  callCount,
  CLEAN,
  decideFinding,
  fakeReviewer,
  type Fixture,
  git,
  headOf,
  lastReview,
  logLines,
  publishable,
  repair,
  reviewOut,
  runLaunch,
  roundCalls,
  storedLaunch,
  fakeRounds,
  shaped,
  testProof,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

import {
  fixed,
  simpler,
  broken,
  improvement,
  regression,
  pending,
  nominate,
  confirmed,
  start,
  reviewedImprovement,
  reviewedAfterRepair,
  vote,
  trialReply,
  dispatch,
  settled,
  peerAmend,
  trace,
  reconsiderGuardRemoval,
} from "./_improvement.ts";
useLaunchFixture();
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
      const previous = storedLaunch(f).repairs.at(-1).trial;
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
  assertStopped(publishable(f), "review-pending");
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
      assertStopped(publishable(f), split ? "review-pending" : "not-accepted");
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
  writeFileSync(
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
  assertStopped(publishable(f), "not-accepted");

  assert.equal(git(dir, "show", "HEAD:calc.ts"), fixed);
  assert.equal(git(dir, "show", "HEAD:peer.txt"), "later edit");
  const final = headOf(f, "HEAD^{tree}");
  assertStopped(publishable(f), "not-accepted");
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

test("resolved incompatibility permits publication after rollback checks and both reviews without a human answer", () => {
  const { f, baseline } = reconsiderGuardRemoval(false);
  assert.equal(headOf(f, "HEAD^{tree}"), baseline);
  assertStopped(publishable(f), "not-accepted");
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
