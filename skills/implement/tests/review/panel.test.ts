import { recordProblem, reviewPlan } from "../../scripts/review/history.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { effective, type Panel } from "../../scripts/review/decisions.ts";
import {
  assertStopped,
  assertSucceeded,
  CLEAN,
  agree,
  fakeGh,
  ISSUE_REPLY,
  judging,
  rewriteReview,
  run,
  decideFinding,
  repair,
  fakeReviewer,
  FINDING,
  type Fixture,
  commitChange,
  lastReview,
  launchFile,
  launchPathOf,
  NEGATIVE_INPUT,
  proofImplemented,
  verifiedWork,
  replayFixture,
  QUOTED,
  review,
  reviewOut,
  runLaunch,
  shaped,
  testProof,
  useLaunchFixture,
  worktreeOf,
  storedLaunch,
  launchRecord,
  type Stored,
} from "../fixtures/launcher.ts";

useLaunchFixture();

test("independent repairs precede a pending question, followed by a fresh review", () => {
  const review = {
    round: 1,
    issue_digest: "d",
    tree: "before",
    verdict: "rejected",
    pending: [{ key: "question" }],
    required: [{ key: "fix" }],
  };
  const stored = { reviews: [review] };
  assert.equal(reviewPlan(stored, "d", "before").kind, "repair");
  assert.equal(reviewPlan(stored, "d", "after").kind, "refresh");
  assert.equal(
    reviewPlan({ reviews: [{ ...review, required: [] }] }, "d", "before").kind,
    "stop",
  );
});

function scenario(
  options: object,
  finding: Record<string, unknown> = { ...FINDING, ...QUOTED },
) {
  const f = proofImplemented();
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self", [finding]) } });
  writeFileSync(join(f.logs, "assessment.json"), JSON.stringify(options));
  return f;
}

const panelOf = (f: Fixture) => lastReview(f).panel as Panel;
const unresolved = {
  judgment: "human-decision",
  missing: ["expected result"],
  question: "Is this covered?",
};

const defective = {
  judgment: "invalid-proof",
  missing: ["implementation measurement"],
  verification: "mock only",
};

test("a defective proof without a correction blocks delivery without asking for a product decision", () => {
  const f = scenario({ initial: { self: defective, independent: defective } });
  reviewOut(f);
  assert.deepEqual(effective(lastReview(f)).repairable, []);
  const stop = assertStopped(runLaunch(f), "review-pending");
  assert.deepEqual(stop.next, {
    action: "report",
    condition: "verification-incomplete",
  });
});

for (const [invalid, expected] of [
  ["failed", /independent: claude -p exited 3/],
  ["missing", /independent .*missing votes.*1-self-1/],
  [{ token: "old" }, /independent .*token mismatch.*1-self-1/],
] as const) {
  test(
    "an incomplete assessment cannot advance " + JSON.stringify(invalid),
    () => {
      const f = scenario({ initial: { independent: invalid } });
      const before = launchFile(f);
      const { detail } = assertStopped(review(f), "review-failed");
      assert.match(String(detail), expected);
      assert.equal(launchFile(f), before);
    },
  );
}

test("a missing self index stops the round without losing history or publishing the temporary path", () => {
  const f = scenario({ initial: { self: "missing-index" } });
  const before = launchFile(f);
  const { detail } = assertStopped(review(f), "review-failed");
  assert.match(
    String(detail),
    /self .*initial index: missing or altered evidence/,
  );
  const path = String(detail).split("altered evidence ")[1];
  assert.equal(existsSync(join(path, "..")), false);
  assert.equal(launchFile(f), before);
  writeFileSync(join(f.logs, "assessment.json"), "{}");
  reviewOut(f);
  const saved = launchFile(f);
  assert.doesNotMatch(saved, /launch-evaluation-/);
  const worktree = worktreeOf(f);
  assert.equal(recordProblem(worktree, launchRecord(worktree)), null);
});

test("a saved panel reconstructs the verdict and requires its original seal on resume", () => {
  const f = scenario({ initial: { independent: unresolved } });
  const result = reviewOut(f);
  const [raw] = storedLaunch(f).reviews;
  assert.ok(raw.panel.stages.length);
  for (const field of [
    "required",
    "verdict",
    "evidence",
    "pending",
    "rechecks",
    "dependency_links",
  ])
    assert.ok(!(field in raw), field);
  const restored = lastReview(f);
  assert.equal(restored.verdict, result.verdict);
  assert.deepEqual(restored.required, result.required);
  rewriteReview(f, 0, (record) => ({ ...record, panel_seal: "0".repeat(64) }));
  assertStopped(runLaunch(f), "review-inconsistent");
});

test("a disagreement about evidence stays blocked without inventing a human decision", () => {
  const f = scenario({
    initial: {
      self: { judgment: "agreement", verification: "documented requirement" },
      independent: {
        judgment: "optional",
        verification: "outside the requirement",
      },
    },
  });
  reviewOut(f);
  const stop = assertStopped(runLaunch(f), "review-pending", "report");
  assert.partialDeepStrictEqual(JSON.parse(String(stop.detail)), {
    key: "1-self-1",
    votes: [
      {
        side: "self",
        judgment: "agreement",
        verification: "documented requirement",
      },
      {
        side: "independent",
        judgment: "optional",
        verification: "outside the requirement",
      },
    ],
  });
  assert.deepEqual(effective(lastReview(f)).repairable, []);
});

test("a reviewer question cannot authorize an invalid proof", () => {
  const f = scenario({ initial: { self: defective, independent: unresolved } });
  reviewOut(f);
  const stop = assertStopped(runLaunch(f), "review-pending", "report");
  assert.match(String(stop.detail), /implementation measurement/);
  assert.ok(String(stop.detail).includes(unresolved.question));
});

test("an explicit open decision goes to a human with the reviewer's question", () => {
  const f = scenario({ initial: { independent: unresolved } });
  reviewOut(f);
  assert.deepEqual(
    panelOf(f).stages.map((s) => s.phase),
    ["initial"],
  );
  assert.equal(effective(lastReview(f)).pending.length, 1);
  const stop = assertStopped(runLaunch(f), "review-pending", "ask");
  assert.equal(JSON.parse(String(stop.detail)).question, unresolved.question);
});

test("the pending conclusion blocks dependent repairs only", () => {
  const state = effective({
    pending: [{ key: "order" }],
    required: [{ key: "one" }, { key: "two" }, { key: "lock" }],
    evidence: [
      { key: "one", depends_on: ["two"] },
      { key: "two", depends_on: ["order"] },
    ],
  });
  assert.deepEqual(state.repairable, [{ key: "lock" }]);
  assert.equal(state.required.length, 3);
});

test("both reviewers verify a corrected toMatchObject proof, including a later relapse", () => {
  const old = testProof(
    "old.test.ts",
    'test("unrelated", () => expect(1).toBe(1));',
  );
  const correction = testProof(
    "actual.test.ts",
    'test("negative", () => expect({ value: double(-1) }).toMatchObject({ value: -2 }));',
  );
  const f = scenario(
    {
      initial: {
        self: {
          correction,
          ...defective,
        },
      },
    },
    { ...FINDING, ...NEGATIVE_INPUT, quote: "", proof: old },
  );
  reviewOut(f);
  const stages = panelOf(f).stages;
  assert.deepEqual(
    stages.map((s) => s.phase),
    ["initial", "verification"],
  );
  assert.equal(stages[0].cases[0].finding.proof.path, old.path);
  assert.equal(stages[1].cases[0].check.base?.verdict, "passes");
  assert.equal(stages[1].cases[0].check.current?.verdict, "fails");
  assert.deepEqual(lastReview(f).required[0].proof, correction);
  const root = worktreeOf(f);
  const change = (expression: string) => {
    writeFileSync(
      join(root, "calc.ts"),
      "export const double = (n: number) => " + expression + ";",
    );
    commitChange(f);
    fakeReviewer(f, CLEAN);
    return reviewOut(f).verdict;
  };
  assert.equal(change("2*n"), "accepted");
  assert.equal(panelOf(f).stages[0].cases[0].check.current?.verdict, "passes");
  for (const expression of ["n+n", "n*2"]) {
    const before = readFileSync(join(f.logs, "initial-self"), "utf8");
    assert.equal(change(expression), "accepted");
    assert.equal(readFileSync(join(f.logs, "initial-self"), "utf8"), before);
    assert.deepEqual(panelOf(f).stages, []);
    assert.deepEqual(
      panelOf(f).monitored?.map((item) => [
        item.finding.proof.path,
        item.check.current?.verdict,
      ]),
      [["actual.test.ts", "passes"]],
    );
  }
  assert.equal(change("0"), "rejected");
  assert.deepEqual(lastReview(f).required[0].proof, correction);
  assert.equal(panelOf(f).stages[0].cases[0].check.current?.verdict, "fails");
});

test("a targeted fault is checked in isolation and the original passing result survives", () => {
  const proof = testProof(
    "positive.test.ts",
    'test("positive", () => expect(double(1)).toBe(2));',
  );
  const fault = { path: "calc.ts", before: "n * 2", after: "n * 3" };
  const f = scenario(
    { initial: { independent: { fault } } },
    { ...FINDING, quote: "", proof },
  );
  assert.equal(reviewOut(f).verdict, "accepted");
  const { stages } = panelOf(f);
  assert.equal(stages[1].cases[0].fault?.result.verdict, "fails");
  assert.equal(stages[1].cases[0].check.current?.verdict, "passes");
  assert.ok(
    readFileSync(join(worktreeOf(f), "calc.ts"), "utf8").includes(fault.before),
  );
  assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
});

test("competing corrections with different observed outcomes remain pending", () => {
  const proposal = (name: string, input: number) => ({
    ...defective,
    correction: testProof(
      name + ".test.ts",
      'test("case", () => expect(double(' +
        input +
        ")).toBe(" +
        2 * input +
        "));",
    ),
  });
  const self = proposal("wrong", 1);
  const independent = proposal("negative", -1);
  const f = scenario(
    {
      initial: { self, independent },
    },
    {
      ...FINDING,
      ...NEGATIVE_INPUT,
      quote: "",
      proof: testProof(
        "mock.test.ts",
        'test("mock", () => expect(1).toBe(1));',
      ),
    },
  );
  reviewOut(f);
  const { stages } = panelOf(f);
  assert.deepEqual(
    stages[0].trials?.["1-self-1"].map((t) => t.check.current?.verdict),
    ["passes", "fails"],
  );
  assert.deepEqual(
    stages.map((stage) => stage.phase),
    ["initial"],
  );
  const active = effective(lastReview(f));
  assert.deepEqual(active.repairable, []);
  assert.equal(active.pending.length, 1);
  assertStopped(runLaunch(f), "review-pending");
});

test("matching measurements of competing proofs go to verification", () => {
  const proposal = (name: string) => ({
    ...defective,
    correction: testProof(
      name + ".test.ts",
      'test("negative",()=>expect(double(-1)).toBe(-2));',
    ),
  });
  const f = scenario(
    { initial: { self: proposal("left"), independent: proposal("right") } },
    {
      ...FINDING,
      ...NEGATIVE_INPUT,
      quote: "",
      proof: testProof("mock.test.ts", 'test("mock",()=>expect(1).toBe(1));'),
    },
  );
  reviewOut(f);
  const { stages } = panelOf(f);
  assert.deepEqual(
    stages[0].trials?.["1-self-1"].map((t) => t.check.current?.verdict),
    ["fails", "fails"],
  );
  assert.equal(stages[1].phase, "verification");
  assert.equal(effective(lastReview(f)).repairable.length, 1);
});
for (const detected of [true, false])
  test("competing faults require both detections, detected=" + detected, () => {
    const proof = testProof(
      "positive.test.ts",
      'test("positive",()=>expect(double(1)).toBe(2));',
    );
    const proposal = (after: string) => ({
      fault: { path: "calc.ts", before: "n * 2", after },
    });
    const f = scenario(
      {
        initial: {
          self: proposal("n * 3"),
          independent: proposal(detected ? "n * 4" : "2 * n"),
        },
      },
      { ...FINDING, quote: "", proof },
    );
    assert.equal(reviewOut(f).verdict, detected ? "accepted" : "rejected");
    assert.deepEqual(
      panelOf(f).stages[0].trials?.["1-self-1"].map((t) => t.tested?.verdict),
      ["fails", detected ? "fails" : "passes"],
    );
  });
for (const corrected of [false, true])
  test(
    "confirmation needs proof verification before repair, corrected=" +
      corrected,
    () => {
      const f = scenario(
        { initial: { self: defective, independent: unresolved } },
        {
          ...FINDING,
          ...NEGATIVE_INPUT,
          quote: "",
          proof: testProof(
            "mock.test.ts",
            'test("mock", () => expect(0).toBe(-2));',
          ),
        },
      );
      reviewOut(f);
      assertSucceeded(
        decideFinding(f, "1-self-1", "require", "Negative inputs must double"),
      );
      assertStopped(repair(f), "nothing-to-repair");
      const correction = testProof(
        "negative.test.ts",
        'test("negative", () => expect(double(-1)).toBe(-2));',
      );
      fakeReviewer(f, CLEAN);
      const request = corrected
        ? { ...defective, correction }
        : {
            judgment: "agreement",
          };
      writeFileSync(
        join(f.logs, "assessment.json"),
        JSON.stringify({ initial: { self: request, independent: request } }),
      );
      reviewOut(f);
      const { stages } = panelOf(f);
      if (!corrected) {
        assert.deepEqual(effective(lastReview(f)).repairable, []);
        assertStopped(runLaunch(f), "review-pending");
        return;
      }
      assert.deepEqual(
        stages.map((stage) => stage.phase),
        ["initial", "verification"],
      );
      assert.deepEqual(
        effective(lastReview(f)).repairable.map((entry) => entry.proof),
        [correction],
      );
    },
  );

const verifiedScenario = replayFixture(() => verifiedWork());
for (const stages of [undefined, []])
  for (const local of [true, false]) {
    test(
      "damaged assessment returns review-inconsistent, local=" +
        local +
        ", stages=" +
        JSON.stringify(stages),
      () => {
        const f = verifiedScenario();
        fakeReviewer(f, {
          ...CLEAN,
          self: { reply: shaped("self", [{ ...FINDING, ...QUOTED }]) },
        });
        reviewOut(f);
        assert.ok(panelOf(f).stages.length);
        rewriteReview(f, -1, (record) => ({
          ...record,
          panel: { ...(record.panel as Panel), stages },
        }));
        const before = launchFile(f);
        const result = run(f, [
          "resume",
          worktreeOf(f),
          ...(local ? ["--inspect", "local"] : []),
        ]);
        assertStopped(result, "review-inconsistent");
        assert.equal(launchFile(f), before);
      },
    );
  }

for (const input of [-1, -2])
  test("re-agreement allows a corrected proof for " + input, () => {
    const proof = testProof(
      "mock.test.ts",
      'test("mock", () => expect(0).toBe(-2));',
    );
    const f = scenario({}, { ...FINDING, ...QUOTED, proof });
    assert.equal(reviewOut(f).required.length, 1);
    const quote = "Double negative inputs";
    fakeGh(f, { ...ISSUE_REPLY, body: "## 範囲\n- " + quote });
    assertSucceeded(agree(f));
    const previous = { "1-self-1": "open" as const };
    fakeReviewer(f, {
      self: { reply: judging("self2", previous) },
      independent: { reply: judging("ind2", previous) },
    });
    const correction = testProof(
      "negative.test.ts",
      'test("case", () => expect(double(' +
        input +
        ")).toBe(" +
        2 * input +
        "));",
    );
    const request = {
      ...defective,
      quote,
      correction,
    };
    const confirmed = {
      judgment: "agreement",
      quote,
    };
    const answers = (proposal: object, vote: object) =>
      writeFileSync(
        join(f.logs, "assessment.json"),
        JSON.stringify({
          initial: { self: proposal, independent: proposal },
          verification: { self: vote, independent: vote },
        }),
      );
    const before = launchFile(f);
    if (input === -1)
      answers(
        { ...request, correction: { ...correction, path: "not-a-test.ts" } },
        confirmed,
      );
    else answers(request, { ...confirmed, quote: QUOTED.quote });
    const { detail } = assertStopped(review(f), "review-failed");
    assert.match(
      String(detail),
      input === -1 ? /invalid correction: .*path/ : /verification .*quote_id/,
    );
    assert.equal(launchFile(f), before);
    answers(request, confirmed);
    const out = reviewOut(f);
    assert.deepEqual(out.required[0].proof, correction);
    assert.equal(out.required[0].quote, quote);
    const { stages } = panelOf(f);
    assert.equal(stages[0].cases[0].finding.quote, QUOTED.quote);
    assert.equal(stages[1].cases[0].check.current?.verdict, "fails");
    assert.equal(stages[1].cases[0].check.base?.verdict, "passes");
  });

test("different expected outcomes on one line block repair", () => {
  const f = scenario({
    initial: {
      self: { expected: "include setup" },
      independent: { expected: "remove setup" },
    },
  });
  reviewOut(f);
  assert.equal(effective(lastReview(f)).repairable.length, 0);
  assertStopped(runLaunch(f), "review-pending");
});

test("an empty accepted review remains bound to both versions and both replies", () => {
  const f = proofImplemented();
  fakeReviewer(f, CLEAN);
  assert.equal(reviewOut(f).verdict, "accepted");
  const root = worktreeOf(f);
  assert.equal(storedLaunch(f).reviews[0].verdict, undefined);
  const original = launchRecord(root) as Stored;
  assert.equal(recordProblem(root, original), null);
  for (const field of ["base", "tree", "self", "independent"]) {
    const stored = structuredClone(original);
    const last = stored.reviews.at(-1)!;
    if (field === "base") stored.base = "b".repeat(40);
    else if (field === "tree") last.tree = "c".repeat(40);
    else (last[field] as Record<string, unknown>).verified = "different";
    assert.equal(
      recordProblem(root, stored)?.reason,
      "review-inconsistent",
      field,
    );
  }
});

for (const phase of ["initial", "verification"])
  test("restart both reviewers after an interrupted " + phase, () => {
    const initial =
      phase === "initial" ? {} : { self: { correction: positive } };
    const f = scenario({
      initial,
      [phase]: {
        self: { verification: "private rationale" },
        independent: "failed",
      },
    });
    const path = join(dirname(launchPathOf(f)), "evaluation.json");
    const { detail } = assertStopped(review(f), "review-failed");
    assert.match(String(detail), /independent: claude -p exited 3/);
    assert.equal(existsSync(path), false);
    assert.doesNotMatch(launchFile(f), /private rationale/);
    const calls = readFileSync(join(f.logs, "calls"), "utf8");
    writeFileSync(path, "obsolete");
    writeFileSync(
      join(f.logs, "assessment.json"),
      JSON.stringify({
        initial,
        [phase]: { self: { verification: "fresh assessment" } },
      }),
    );
    reviewOut(f);
    assert.deepEqual(
      readFileSync(join(f.logs, "calls"), "utf8")
        .slice(calls.length)
        .trim()
        .split("\n")
        .sort(),
      ["independent", "self"],
    );
    assert.equal(
      panelOf(f).stages.at(-1)?.votes.self[0].verification,
      "fresh assessment",
    );
    assert.equal(readFileSync(path, "utf8"), "obsolete");
  });

test("only the mistaken evaluator corrects the full batch in its session", () => {
  const f = scenario({ initial: { self: { token: "old" } } });
  writeFileSync(join(f.logs, "correct-once"), "");
  reviewOut(f);
  assert.equal(
    readFileSync(join(f.logs, "corrections"), "utf8"),
    "self assessment\n",
  );
  assert.equal(panelOf(f).stages.length, 1);
});

for (const change of [{ depends_on: ["absent"] }, { duplicate: "absent" }]) {
  test(
    "a correction still checks " + JSON.stringify(change) + " and stops once",
    () => {
      const f = scenario({ initial: { self: { quote: "" } } });
      const before = launchFile(f);
      writeFileSync(join(f.logs, "correct-once"), JSON.stringify(change));
      const stopped = assertStopped(review(f), "review-failed");
      assert.match(
        String(stopped.detail),
        "duplicate" in change ? /unknown duplicate/ : /unknown dependency/,
      );
      assert.equal(
        readFileSync(join(f.logs, "corrections"), "utf8"),
        "self assessment\n",
      );
      assert.equal(launchFile(f), before);
    },
  );
}

const positive = testProof(
  "positive.test.ts",
  'test("positive", () => expect(double(1)).toBe(2));',
);
const targeted = { path: "calc.ts", before: "n * 2", after: "n * 3" };

for (const side of ["self", "independent"]) {
  const peer = side === "self" ? "independent" : "self";
  const privateVote = { verification: "private rationale" };
  for (const change of [
    { path: "not-a-test.ts" },
    { content: "" },
    { kind: "unknown" },
  ]) {
    test(
      side + " corrects only its invalid proof " + JSON.stringify(change),
      () => {
        const f = scenario({
          initial: {
            [side]: { correction: { ...positive, ...change } },
            [peer]: privateVote,
          },
        });
        writeFileSync(
          join(f.logs, "correct-once"),
          JSON.stringify({ correction: positive }),
        );
        writeFileSync(
          join(f.logs, "check-private"),
          join(dirname(launchPathOf(f)), "evaluation.json"),
        );
        reviewOut(f);
        assert.equal(
          readFileSync(join(f.logs, "corrections"), "utf8"),
          side + " assessment\n",
        );
        const [initial, verified] = panelOf(f).stages;
        assert.equal(
          initial.votes[peer][0].verification,
          privateVote.verification,
        );
        assert.deepEqual(verified.cases[0].finding.proof, positive);
      },
    );
  }

  test(
    side + " can use a proof proposed by the other evaluator for its fault",
    () => {
      const f = scenario({
        initial: {
          [side]: { fault: targeted },
          [peer]: { correction: positive },
        },
      });
      writeFileSync(join(f.logs, "correct-once"), "");
      reviewOut(f);
      assert.equal(existsSync(join(f.logs, "corrections")), false);
      const verified = panelOf(f).stages[1].cases[0];
      assert.deepEqual(verified.finding.proof, positive);
      assert.deepEqual(verified.fault?.change, targeted);
    },
  );
}

test("an invalid proof followed by a fault without proof shares one correction allowance", () => {
  const f = scenario({
    initial: { self: { correction: { ...positive, content: "" } } },
  });
  writeFileSync(
    join(f.logs, "correct-once"),
    JSON.stringify({ fault: targeted }),
  );
  const stop = assertStopped(review(f), "review-failed");
  assert.match(String(stop.detail), /self 1-self-1.*fault requires a proof/);
  assert.equal(
    readFileSync(join(f.logs, "corrections"), "utf8"),
    "self assessment\n",
  );
});
test("verification sends only revised evidence and preserves unrelated obligations across resume", () => {
  const f = proofImplemented();
  const old = testProof(
    "old.test.ts",
    'test("unrelated",()=>expect(1).toBe(1));',
  );
  const correction = testProof(
    "actual.test.ts",
    'test("negative",()=>expect(double(-1)).toBe(-2));',
  );
  fakeReviewer(f, {
    ...CLEAN,
    self: {
      reply: shaped("self", [
        { ...FINDING, ...NEGATIVE_INPUT, quote: "", proof: old },
        { ...FINDING, ...QUOTED, condition: "documentation" },
      ]),
    },
  });
  writeFileSync(
    join(f.logs, "assessment.json"),
    JSON.stringify({
      initial: {
        self: {
          correction,
          ...defective,
        },
      },
    }),
  );
  reviewOut(f);
  for (const side of ["self", "independent"]) {
    const input = JSON.parse(
      readFileSync(join(f.logs, "verification-" + side), "utf8"),
    );
    assert.deepEqual(
      input.cases.map((c: { key: string }) => c.key),
      ["1-self-1"],
    );
    assert.deepEqual(
      input.original.map((c: { key: string }) => c.key),
      ["1-self-1"],
    );
  }
  const saved = lastReview(f);
  assert.deepEqual(
    saved.required.map((item) => item.key),
    ["1-self-1", "1-self-2"],
  );
  assert.equal(recordProblem(worktreeOf(f), launchRecord(worktreeOf(f))), null);
});
