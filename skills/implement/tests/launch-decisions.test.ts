import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { effective } from "../scripts/decisions.ts";
import { preparedAt } from "../scripts/launch-state.ts";
import { nextOf } from "../scripts/rounds.ts";
import { convergenceStop } from "../scripts/review-history.ts";
import {
  checkedPackage,
  commitToBase,
  legacyReview,
  assertStopped,
  assertSucceeded,
  CLEAN,
  commitFile,
  decideFinding,
  fakeClaude,
  fakeContinuer,
  continueWork,
  fakeGh,
  fakeRepairer,
  fakeReviewer,
  FINDING,
  fixture,
  git,
  implementAt,
  ISSUE_REPLY,
  lastReview,
  launchFile,
  prepare,
  repair,
  REPAIR_REPLY,
  review,
  reviewOut,
  rewriteReview,
  run,
  runLaunch,
  SESSION_REPLY,
  shaped,
  useLaunchFixture,
  reused,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

const quote = "Keep locks intact while processing the queue.";
const example = (condition: string, expected: string, observed: string) => ({
  ...FINDING,
  location: "queue.ts:1",
  condition,
  quote,
  problem: condition + " returned " + observed,
  evidence: {
    occurrence: "queue.ts",
    expected,
    observed,
    impact: "wrong " + condition,
  },
  proof: {
    kind: "test",
    path: "queue.test.ts",
    rule: "",
    content:
      'import { expect, test } from "bun:test"; import { read } from "./queue"; test("queue", () => expect(' +
      condition +
      ").toBe(" +
      expected +
      "));",
  },
});
const reverse = example('read("reverse")', "2", "1");
const locks = ["owner", "expiry", "release"].map((name) =>
  example('read("' + name + '")', "1", "0"),
);

function reviewedQueue(
  findings = [reverse],
  line = quote,
  independent: typeof findings = [],
  checks = false,
) {
  const f = fixture();
  fakeGh(f, { ...ISSUE_REPLY, body: "## 範囲\n- " + line });
  if (checks) {
    commitToBase(f, checkedPackage("! grep broken queue.ts"));
    writeFileSync(
      join(f.bin, "bun"),
      `#!/bin/sh
[ "$1" = install ] && exit 0
exec '${process.execPath}' "$@"
`,
      { mode: 0o755 },
    );
  } else commitFile(f.repo, "package.json", '{"packageManager":"bun@1.4.5"}');
  commitFile(f.repo, "queue.ts", "export const read = (name: string) => 1;");
  if (findings.some((item) => item.evidence.occurrence === "contract.txt"))
    commitFile(f.repo, "contract.txt", 'read("reverse") => 2');
  git(f.repo, "push", "-q", "origin", "main");
  assertSucceeded(prepare(f));
  fakeClaude(
    f,
    "echo 'export const read = (name: string) => name === \"reverse\" ? 1 : 0;' > queue.ts\n" +
      SESSION_REPLY,
  );
  assertSucceeded(implementAt(f));
  fakeReviewer(f, {
    independent: { reply: shaped("other", independent) },
    self: { reply: shaped("self", findings) },
  });
  reviewOut(f);
  return f;
}

const queue = reused("queue-review", reviewedQueue);

test("the same failed mock needs an explicit requirement or a verified occurrence and expectation", () => {
  const general = "read => 2";
  const explicit = reverse.condition + " => 2";
  const cases = ["contract.txt", "https://example.org/docs"].map(
    (occurrence) => ({
      ...reverse,
      quote: general,
      evidence: { ...reverse.evidence, occurrence },
    }),
  );
  const optional = queue(
    [
      {
        ...reverse,
        quote: general,
        evidence: { ...reverse.evidence, occurrence: "hypothesis" },
      },
    ],
    general,
  );
  assert.equal(lastReview(optional).verdict, "accepted");
  assert.deepEqual(assertSucceeded(runLaunch(optional)).steps, []);
  const abnormal = queue(
    [
      {
        ...reverse,
        quote: explicit,
        evidence: { ...reverse.evidence, occurrence: "issue" },
      },
    ],
    explicit,
  );
  assert.deepEqual(
    lastReview(abnormal).required.map((item) => item.key),
    ["1-self-1"],
  );
  const f = queue(cases, general + "\n- read contract: contract.txt");
  const last = lastReview(f);
  assert.deepEqual(
    (last.evidence as { priority: string }[]).map((item) => item.priority),
    ["required", "pending"],
  );
  assert.deepEqual(
    last.required.map((item) => item.key),
    ["1-self-1"],
  );
});

test("only the three independent lock regressions reach repair before the reverse order is reassessed", () => {
  const f = queue([reverse, ...locks]);
  const worktree = worktreeOf(f);
  const args = assertSucceeded(run(f, { action: "inspect", worktree }))
    .decision_args as string[];
  assertStopped(run(f, { action: "publishable", worktree }), "not-accepted");
  const before = launchFile(f);
  for (const [key, reason] of [
    ["1-self-1", " "],
    ["unknown", "reason"],
  ]) {
    assertStopped(run(f, [...args, key, "waive", reason]), "invalid-decision");
    assert.equal(launchFile(f), before);
  }
  fakeRepairer(
    f,
    "echo 'export const read = () => 1;' > queue.ts\n" + REPAIR_REPLY,
  );
  assertSucceeded(repair(f));
  const lines = readFileSync(join(f.logs, "repair-stdin"), "utf8")
    .split("\n")
    .filter((line) => line.startsWith('{"key"'));
  assert.deepEqual(
    lines.map((line) => JSON.parse(line).condition),
    locks.map((lock) => lock.condition),
  );
  fakeReviewer(f, CLEAN);
  const stopped = assertStopped(runLaunch(f), "review-pending");
  assert.match(String(stopped.detail), /1-self-1.*expected behavior/);
  assertStopped(
    run(f, [...args, "1-self-1", "waive", "stale"]),
    "review-stale",
  );
  assertStopped(run(f, { action: "publishable", worktree }), "review-pending");
  assert.equal(lastReview(f).verdict, "rejected");
  assertSucceeded(decideFinding(f, "1-self-1", "waive", "order unspecified"));
  assert.equal(reviewOut(f).verdict, "accepted");
});

test("a waiver survives a new reporter and wording, but not a new measurement or another counterexample", () => {
  const f = queue([reverse], quote, [
    { ...reverse, problem: "reversed queue" },
  ]);
  assertSucceeded(decideFinding(f, "1-self-1", "waive", "order unspecified"));
  assertStopped(
    run(f, { action: "publishable", worktree: worktreeOf(f) }),
    "not-accepted",
  );
  fakeReviewer(f, {
    ...CLEAN,
    independent: {
      reply: shaped("other", [{ ...reverse, problem: "order differs" }]),
    },
  });
  assert.equal(reviewOut(f).verdict, "accepted");
  const local = assertSucceeded(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.deepEqual(local.unresolved, []);
  assert.deepEqual(local.verdicts, ["rejected", "accepted"]);
  const body = assertSucceeded(
    run(f, { action: "body", worktree: worktreeOf(f) }),
  );
  assert.doesNotMatch(
    String(body.body),
    /order unspecified|order differs|reverse/,
  );
  fakeReviewer(f, {
    ...CLEAN,
    self: {
      reply: shaped("again", [
        reverse,
        locks[0],
        { ...reverse, evidence: { ...reverse.evidence, impact: "lost lock" } },
      ]),
    },
  });
  const out = reviewOut(f);
  assert.deepEqual(
    out.required.map((item) => item.key),
    ["3-self-2"],
  );
  assert.deepEqual(
    effective(lastReview(f)).pending.map((item) => item.key),
    ["3-self-3"],
  );
  assert.match(JSON.stringify(lastReview(f).evidence), /impact changed/);
});

for (const finding of [reverse, locks[0]])
  test(
    "a final waiver still checks suppression for " + finding.condition,
    () => {
      const f = queue([finding]);
      const worktree = worktreeOf(f);
      writeFileSync(join(worktree, ".ignore"), "queue.ts");
      const stale = launchFile(f);
      assertStopped(
        decideFinding(f, "1-self-1", "waive", "not covered"),
        "review-stale",
      );
      assert.equal(launchFile(f), stale);
      unlinkSync(join(worktree, ".ignore"));
      assertSucceeded(decideFinding(f, "1-self-1", "waive", "not covered"));
      writeFileSync(join(worktree, ".ignore"), "queue.ts");
      git(worktree, "add", ".ignore");
      git(worktree, "commit", "--amend", "--no-edit", "-q");
      assertStopped(review(f), "proof-suppressed");
      rewriteReview(f, -1, (record) => ({ ...record, tree: "damaged" }));
      assertStopped(runLaunch(f), "review-inconsistent");
    },
  );

test("confirmation counts the original pending round, excluding waived rounds and keeping other findings on the same line", () => {
  const f = queue();
  assertSucceeded(
    decideFinding(
      f,
      "1-self-1",
      "require",
      "Reverse is part of the existing order guarantee",
    ),
  );
  const latest = lastReview(f);
  const { required } = effective(latest);
  assert.equal(required.length, 1);
  const prior = (round: number, keep: boolean) => ({
    round,
    issue_digest: latest.issue_digest,
    required: [
      { ...required[0], key: round + "-independent-1" },
      ...(keep ? [{ ...required[0], key: round + "-self-2" }] : []),
    ],
    decisions: [{ key: round + "-independent-1", judgment: "waive" }],
  });
  const third = {
    round: 3,
    issue_digest: latest.issue_digest,
    required: [{ ...required[0], key: "3-self-1" }],
  };
  const stop = (keep: boolean) =>
    convergenceStop(
      ".",
      { reviews: [prior(1, keep), prior(2, keep), third] },
      third,
    );
  assert.equal(stop(false), null);
  const result = stop(true);
  assert.ok(result?.kind === "stop" && result.reason === "not-settling");
  assert.match(result.detail, /round 1 .*round 2 .*round 3/);
});

test("two repaired rounds still stop before a third repair when the person confirms reverse order", () => {
  const f = queue([example('read("first")', "2", "0")]);
  for (const [index, next] of [
    example('read("second")', "2", "0"),
    reverse,
  ].entries()) {
    const key = index + 1 + "-self-1";
    assertSucceeded(
      decideFinding(
        f,
        key,
        "require",
        "The existing queue guarantee applies here",
      ),
    );
    const done = index ? '["first","second"]' : '["first"]';
    fakeRepairer(
      f,
      "echo 'export const read = (name: string) => " +
        done +
        '.includes(name) ? 2 : name === "reverse" ? 1 : 0;\' > queue.ts\n' +
        REPAIR_REPLY,
    );
    assertSucceeded(repair(f));
    fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self", [next]) } });
    reviewOut(f);
    const results = lastReview(f).rechecks as {
      key: string;
      state: string;
      current: { verdict: string };
    }[];
    assert.deepEqual(
      results.map((item) => [item.key, item.state, item.current.verdict]),
      [
        [key, "fixed", "passes"],
        ...(index ? [["1-self-1", "watch", "passes"]] : []),
      ],
    );
  }
  assertStopped(runLaunch(f), "review-pending");
  assertSucceeded(
    decideFinding(
      f,
      "3-self-1",
      "require",
      "The existing guarantee includes reverse order",
    ),
  );
  const out = assertStopped(runLaunch(f), "not-settling");
  assert.match(
    String(out.detail),
    /round 1 \(1-self-1\).*round 2 \(2-self-1\).*round 3 \(3-self-1\)/,
  );
  assert.deepEqual(out.steps, []);
});

test("a waived legacy required finding still forces review and stays out of the PR", () => {
  const f = queue([locks[0]]);
  rewriteReview(f, -1, ({ verdict: _v, ...legacy }) => legacyReview(legacy));
  assertSucceeded(decideFinding(f, "1-self-1", "waive", "private exception"));
  assertStopped(
    run(f, { action: "body", worktree: worktreeOf(f) }),
    "not-accepted",
  );
  fakeReviewer(f, CLEAN);
  assert.equal(reviewOut(f).verdict, "accepted");
  const body = assertSucceeded(
    run(f, { action: "body", worktree: worktreeOf(f) }),
  );
  assert.doesNotMatch(
    String(body.body),
    /private exception|owner.*returned|Findings and responses/,
  );
});

test("a changed observation invalidates a waiver, including on disk", () => {
  const f = queue();
  const worktree = worktreeOf(f);
  assertSucceeded(decideFinding(f, "1-self-1", "waive", "order unspecified"));
  fakeReviewer(f, {
    ...CLEAN,
    independent: { reply: shaped("other", [reverse]) },
  });
  assert.equal(reviewOut(f).verdict, "accepted");
  const intact = lastReview(f);
  rewriteReview(f, -1, (record) => ({
    ...record,
    evidence: JSON.parse(
      JSON.stringify(record.evidence).replace("reverse", "other"),
    ),
  }));
  assertStopped(runLaunch(f), "review-inconsistent");
  rewriteReview(f, -1, () => intact);
  writeFileSync(join(worktree, "queue.ts"), "export const read = () => 3;");
  git(worktree, "add", "queue.ts");
  git(worktree, "commit", "--amend", "--no-edit", "-q");
  fakeReviewer(f, {
    ...CLEAN,
    independent: {
      reply: shaped("new", [example(reverse.condition, "2", "3")]),
    },
  });
  assert.equal(reviewOut(f).verdict, "rejected");
  assert.match(
    JSON.stringify(lastReview(f).evidence),
    /observed current difference/,
  );
});

for (const fixed of [false, true])
  test("a changed tree refreshes a pending proof, fixed=" + fixed, () => {
    const f = queue();
    const worktree = worktreeOf(f);
    writeFileSync(
      join(worktree, "queue.ts"),
      "export const read = () => " + (fixed ? 2 : 1) + ";",
    );
    git(worktree, "add", "queue.ts");
    git(worktree, "commit", "--amend", "--no-edit", "-q");
    const before = launchFile(f);
    assertStopped(
      decideFinding(f, "1-self-1", "waive", "stale"),
      "review-stale",
    );
    assert.equal(launchFile(f), before);
    fakeReviewer(f, CLEAN);
    if (fixed) assertSucceeded(runLaunch(f));
    else {
      assertSucceeded(run(f, ["resume", worktree, "--recover", "review"]));
      assertStopped(runLaunch(f), "review-pending");
    }
    const last = lastReview(f);
    assert.equal(last.round, 2);
    assert.equal(last.verdict, fixed ? "accepted" : "rejected");
    assert.equal(effective(last).pending.length, fixed ? 0 : 1);
    const local = assertSucceeded(run(f, { action: "inspect", worktree }));
    assert.equal((local.unresolved as unknown[]).length, fixed ? 0 : 1);
  });

test("new verified reachability prevents automatic reuse of a mock-only decision", () => {
  const f = queue();
  assertSucceeded(
    decideFinding(
      f,
      "1-self-1",
      "waive",
      "Production never invokes this input",
    ),
  );
  const reply = shaped("other", [reverse]);
  (reply.structured_output as Record<string, unknown>).verified =
    "queue.ts:1 production invokes read now, 5 calls observed";
  fakeReviewer(f, { ...CLEAN, independent: { reply } });
  assert.equal(reviewOut(f).verdict, "rejected");
  assert.match(JSON.stringify(lastReview(f).evidence), /verified/);
});

test("a new route in the cited file reopens a waiver even when the assertion fails identically", () => {
  const f = queue();
  const worktree = worktreeOf(f);
  assertSucceeded(
    decideFinding(
      f,
      "1-self-1",
      "waive",
      "No production path calls read with this input",
    ),
  );
  const path = join(worktree, "queue.ts");
  writeFileSync(
    path,
    readFileSync(path, "utf8") +
      '\nexport const productionResult = read("reverse");\n',
  );
  git(worktree, "add", "queue.ts");
  git(worktree, "commit", "--amend", "--no-edit", "-q");
  fakeReviewer(f, {
    ...CLEAN,
    independent: { reply: shaped("second", [reverse]) },
  });
  assertStopped(runLaunch(f), "review-pending");
  assert.match(
    JSON.stringify(lastReview(f).evidence),
    /source production route/,
  );
});

test("a changed pending tree cannot bypass the suppression check", () => {
  const f = queue();
  const worktree = worktreeOf(f);
  writeFileSync(join(worktree, ".ignore"), "queue.ts");
  git(worktree, "add", ".ignore");
  git(worktree, "commit", "--amend", "--no-edit", "-q");
  assertStopped(runLaunch(f), "proof-suppressed");
  assertStopped(review(f), "proof-suppressed");
  assert.equal(lastReview(f).round, 1);
});

test("a pending unquoted failure stays unresolved when a changed tree cannot run the proof", () => {
  const f = queue([{ ...reverse, quote: "" }]);
  const worktree = worktreeOf(f);
  writeFileSync(join(worktree, "package.json"), "{}");
  git(worktree, "add", "package.json");
  git(worktree, "commit", "--amend", "--no-edit", "-q");
  fakeReviewer(f, CLEAN);
  assertStopped(runLaunch(f), "review-pending");
  assert.deepEqual(
    effective(lastReview(f)).pending.map((entry) => entry.key),
    ["1-self-1"],
  );
});

test("a moved finding with a renamed test still inherits a waiver after a blank line is inserted", () => {
  const f = queue();
  const worktree = worktreeOf(f);
  assertSucceeded(
    decideFinding(f, "1-self-1", "waive", "Reverse order is unspecified"),
  );
  const path = join(worktree, "queue.ts");
  writeFileSync(path, "\n" + readFileSync(path, "utf8"));
  git(worktree, "add", "queue.ts");
  git(worktree, "commit", "--amend", "--no-edit", "-q");
  const renamed = {
    ...reverse,
    location: "queue.ts:2",
    evidence: { ...reverse.evidence, impact: "the same order is reversed" },
    proof: {
      ...reverse.proof,
      path: "moved.test.ts",
      content: reverse.proof.content.replace('test("queue"', 'test("reverse"'),
    },
  };
  fakeReviewer(f, {
    ...CLEAN,
    independent: { reply: shaped("second", [renamed]) },
  });
  assert.equal(reviewOut(f).verdict, "accepted");
});

test("a carried failure inherits a waiver for the measured recheck only", () => {
  const f = queue([locks[0]]);
  const worktree = worktreeOf(f);
  fakeRepairer(
    f,
    "echo 'export const read = () => 9;' > queue.ts\n" + REPAIR_REPLY,
  );
  assertSucceeded(repair(f));
  fakeReviewer(f, CLEAN);
  assert.equal(reviewOut(f).verdict, "rejected");
  assertSucceeded(
    decideFinding(f, "1-self-1", "waive", "9 is an allowed result"),
  );
  const allowed = example(locks[0].condition, "1", "9");
  fakeReviewer(f, {
    ...CLEAN,
    independent: { reply: shaped("other", [allowed]) },
  });
  assert.equal(reviewOut(f).verdict, "accepted");
  writeFileSync(
    join(worktree, "queue.ts"),
    'export const read = (name: string) => name === "reverse" ? 1 : 0;\n',
  );
  git(worktree, "add", "queue.ts");
  git(worktree, "commit", "--amend", "--no-edit", "-q");
  fakeReviewer(f, {
    ...CLEAN,
    independent: { reply: shaped("again", [locks[0]]) },
  });
  assert.equal(reviewOut(f).verdict, "rejected");
  assert.deepEqual(
    effective(lastReview(f)).required.map((entry) => entry.key),
    ["4-independent-1"],
  );
});

test("a later key refers directly to the original waiver after two empty rounds", () => {
  const f = queue();
  assertSucceeded(decideFinding(f, "1-self-1", "waive", "order unspecified"));
  fakeReviewer(f, CLEAN);
  for (let i = 0; i < 2; i++) assert.equal(reviewOut(f).verdict, "accepted");
  const moved = {
    ...reverse,
    location: "moved.ts:8",
    proof: { ...reverse.proof, path: "another.test.ts" },
  };
  fakeReviewer(f, { ...CLEAN, independent: { reply: shaped("new", [moved]) } });
  assert.equal(reviewOut(f).verdict, "accepted");
  const last = lastReview(f);
  const [item] = last.evidence as Record<string, unknown>[];
  assert.equal(item.key, "4-independent-1");
  assert.deepEqual(item.inherited, { round: 1, key: "1-self-1" });
  assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
  for (const inherited of [undefined, { round: 2, key: "1-self-1" }]) {
    rewriteReview(f, -1, () => ({
      ...last,
      evidence: [{ ...item, inherited }],
    }));
    assertStopped(runLaunch(f), "review-inconsistent");
  }
});

test("a failed check during independent repair is recovered before refreshing pending order", () => {
  const f = queue([reverse, ...locks], quote, [], true);
  const worktree = worktreeOf(f);
  fakeRepairer(
    f,
    "echo 'export const read = () => 1; const broken = true;' > queue.ts\n" +
      REPAIR_REPLY,
  );
  assertStopped(repair(f), "check-failed");
  assert.deepEqual(nextOf(worktree, preparedAt(worktree)), {
    kind: "call",
    action: "continue",
  });
  fakeContinuer(
    f,
    "echo 'export const read = () => 1;' > queue.ts\n" + SESSION_REPLY,
  );
  assertSucceeded(continueWork(f));
  const continued = readFileSync(join(f.logs, "continue-stdin"), "utf8")
    .split("\n")
    .filter((line) => line.startsWith('{"key"'));
  assert.deepEqual(
    continued.map((line) => JSON.parse(line).condition),
    locks.map((lock) => lock.condition),
  );
  fakeReviewer(f, CLEAN);
  assertStopped(runLaunch(f), "review-pending");
  assert.deepEqual(
    effective(lastReview(f)).pending.map((item) => item.key),
    ["1-self-1"],
  );
  assert.deepEqual(lastReview(f).required, []);
});
