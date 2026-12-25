import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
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
  fixture,
  git,
  implementAt,
  ISSUE_REPLY,
  lastReview,
  logLines,
  prepare,
  publishable,
  REPAIR_REPLY,
  reviewOut,
  runLaunch,
  SESSION_REPLY,
  shaped,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

import {
  quote,
  signature,
  fixed,
  simpler,
  broken,
  edit,
  improvement,
  regression,
  pending,
  assumption,
  nominate,
  start,
  dispatch,
  settled,
  branch,
  branched,
} from "./_improvement.ts";
useLaunchFixture();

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
