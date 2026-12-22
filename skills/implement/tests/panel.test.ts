import { recordProblem } from "../scripts/review-history.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { dirname, join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  effective,
  reviewRoute,
  sealPanel,
  type Panel,
} from "../scripts/decisions.ts";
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
  git,
  lastReview,
  launchFile,
  launchPathOf,
  NEGATIVE_INPUT,
  proofImplemented,
  QUOTED,
  review,
  reviewOut,
  runLaunch,
  shaped,
  testProof,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

test("independent repairs precede a pending question, followed by a fresh review", () => {
  assert.equal(reviewRoute(true, true, true, false), "repair");
  assert.equal(reviewRoute(true, true, true, true), "refresh");
  assert.equal(reviewRoute(true, true, false, false), "stop");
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
  priority: "pending",
  support: "none",
  missing: ["expected result"],
  question: "Is this covered?",
};

for (const invalid of [
  "failed",
  "missing",
  { token: "old" },
  { current: "passes" },
  { key: "other" },
  {
    waivers: [{ round: 1, key: "1-self-1", applies: true, reason: "invented" }],
  },
]) {
  test(
    "an incomplete assessment cannot advance " + JSON.stringify(invalid),
    () => {
      const f = scenario({ initial: { independent: invalid } });
      const before = launchFile(f);
      assertStopped(review(f), "review-failed");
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
  assert.equal(recordProblem(worktreeOf(f), JSON.parse(saved)), null);
});

for (const remains of [true, false])
  test("exchange evidence once, unresolved=" + remains, () => {
    const f = scenario({
      initial: { independent: unresolved },
      reconsider: remains ? { independent: unresolved } : {},
    });
    reviewOut(f);
    const panel = panelOf(f);
    assert.deepEqual(
      panel.stages.map((s) => s.phase),
      ["initial", "reconsider"],
    );
    for (const side of ["self", "independent"]) {
      const input = (phase: string) =>
        JSON.parse(readFileSync(join(f.logs, phase + "-" + side), "utf8"));
      assert.equal(input("initial").exchange, undefined);
      assert.deepEqual(input("reconsider").exchange, panel.stages[0].votes);
    }
    const active = effective(lastReview(f));
    assert.equal(active.pending.length, Number(remains));
    assert.equal(active.required.length, Number(!remains));
    if (remains) assertStopped(runLaunch(f), "review-pending");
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
    { initial: { self: { correction, valid: false, ...unresolved } } },
    { ...FINDING, ...NEGATIVE_INPUT, quote: "", proof: old },
  );
  reviewOut(f);
  const stages = panelOf(f).stages;
  assert.deepEqual(
    stages.map((s) => s.phase),
    ["initial", "verification", "reconsider"],
  );
  const exchange = JSON.parse(
    readFileSync(join(f.logs, "reconsider-independent"), "utf8"),
  );
  assert.deepEqual(exchange.initial_reasons, stages[0].votes);
  assert.deepEqual(exchange.exchange, stages[1].votes);
  assert.equal(stages[0].cases[0].finding.proof.path, old.path);
  assert.equal(stages[1].votes.independent[0].base, "passes");
  assert.equal(stages[1].votes.independent[0].current, "fails");
  assert.deepEqual(lastReview(f).required[0].proof, correction);
  const root = worktreeOf(f);
  const change = (expression: string) => {
    writeFileSync(
      join(root, "calc.ts"),
      "export const double = (n: number) => " + expression + ";",
    );
    git(root, "add", "calc.ts");
    git(root, "commit", "--amend", "--no-edit", "-q");
    fakeReviewer(f, CLEAN);
    return reviewOut(f).verdict;
  };
  assert.equal(change("2*n"), "accepted");
  assert.equal(panelOf(f).stages[0].votes.self[0].current, "passes");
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
  assert.equal(panelOf(f).stages[0].votes.self[0].current, "fails");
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
  assert.equal(stages[1].votes.self[0].current, "passes");
  assert.ok(
    readFileSync(join(worktreeOf(f), "calc.ts"), "utf8").includes(fault.before),
  );
  assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
});

for (const resolved of [false, true])
  test(
    "competing corrections exchange once before any verification, resolved=" +
      resolved,
    () => {
      const proposal = (name: string, input: number) => ({
        ...unresolved,
        valid: false,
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
          reconsider: { self: resolved ? independent : self, independent },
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
        stages.map((stage) => stage.phase),
        resolved
          ? ["initial", "reconsider", "verification"]
          : ["initial", "reconsider"],
      );
      const active = effective(lastReview(f));
      if (resolved) {
        assert.deepEqual(active.repairable[0].proof, independent.correction);
        assert.equal(stages[2].votes.self[0].current, "fails");
        assert.equal(stages[2].votes.independent[0].base, "passes");
      } else {
        assert.deepEqual(active.repairable, []);
        assert.equal(active.pending.length, 1);
        assertStopped(runLaunch(f), "review-pending");
      }
    },
  );

for (const corrected of [false, true])
  test(
    "confirmation needs proof verification before repair, corrected=" +
      corrected,
    () => {
      const invalid = {
        ...unresolved,
        valid: false,
        verification: "mock only",
      };
      const f = scenario(
        { initial: { self: invalid, independent: invalid } },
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
        ? { ...invalid, correction }
        : {
            priority: "required",
            support: "agreement",
            valid: true,
            missing: [],
            question: "",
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

for (const stages of [undefined, []])
  for (const local of [true, false]) {
    test(
      "damaged assessment returns review-inconsistent, local=" +
        local +
        ", stages=" +
        JSON.stringify(stages),
      () => {
        const f = scenario({});
        reviewOut(f);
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
    const request = { ...unresolved, quote, valid: false, correction };
    const confirmed = {
      priority: "required",
      support: "agreement",
      quote,
      valid: true,
      missing: [],
      question: "",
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
    assertStopped(review(f), "review-failed");
    assert.equal(launchFile(f), before);
    answers(request, confirmed);
    const out = reviewOut(f);
    assert.deepEqual(out.required[0].proof, correction);
    assert.equal(out.required[0].quote, quote);
    const { stages } = panelOf(f);
    assert.equal(stages[0].cases[0].finding.quote, QUOTED.quote);
    assert.equal(stages[1].votes.self[0].current, "fails");
    assert.equal(stages[1].votes.independent[0].base, "passes");
  });

for (const resolved of [true, false]) {
  test(
    "different expected outcomes on one line get one exchange, resolved=" +
      resolved,
    () => {
      const self = { expected: "include setup" };
      const independent = { expected: "remove setup" };
      const f = scenario({
        initial: { self, independent },
        reconsider: { self, independent: resolved ? self : independent },
      });
      reviewOut(f);
      assert.deepEqual(
        panelOf(f).stages.map((stage) => stage.phase),
        ["initial", "reconsider"],
      );
      const active = effective(lastReview(f));
      assert.equal(active.repairable.length, Number(resolved));
      assert.equal(active.pending.length, Number(!resolved));
      if (!resolved) assertStopped(runLaunch(f), "review-pending");
    },
  );
}

test("an empty accepted review remains bound to both versions and both replies", () => {
  const f = proofImplemented();
  fakeReviewer(f, CLEAN);
  assert.equal(reviewOut(f).verdict, "accepted");
  const original = JSON.parse(launchFile(f));
  const root = worktreeOf(f);
  assert.equal(recordProblem(root, original), null);
  for (const field of ["base", "tree", "self", "independent"]) {
    const stored = structuredClone(original);
    const last = stored.reviews.at(-1);
    if (field === "base") stored.base = "b".repeat(40);
    else if (field === "tree") last.tree = "c".repeat(40);
    else last[field].verified = "different";
    assert.equal(
      recordProblem(root, stored)?.reason,
      "review-inconsistent",
      field,
    );
  }
});

test("resume an interrupted evaluation without repeating discovery or the other vote", () => {
  const f = scenario({
    initial: {
      self: { verification: "private rationale" },
      independent: "failed",
    },
  });
  const checkpoint = join(dirname(launchPathOf(f)), "evaluation.json");
  writeFileSync(join(f.logs, "check-private"), checkpoint);
  assertStopped(review(f), "review-failed");
  assert.match(readFileSync(checkpoint, "utf8"), /private rationale/);
  assert.doesNotMatch(launchFile(f), /private rationale/);
  const calls = readFileSync(join(f.logs, "calls"), "utf8");
  writeFileSync(
    join(f.logs, "assessment.json"),
    JSON.stringify({ initial: { self: "failed" } }),
  );
  reviewOut(f);
  assert.equal(readFileSync(join(f.logs, "calls"), "utf8"), calls);
  assert.equal(
    panelOf(f).stages[0].votes.self[0].verification,
    "private rationale",
  );
  assert.equal(existsSync(checkpoint), false);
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

for (const change of ["answer", "tree"]) {
  test("reject saved evaluation after a change to the " + change, () => {
    const f = scenario({ initial: { independent: "failed" } });
    assertStopped(review(f), "review-failed");
    const path = join(dirname(launchPathOf(f)), "evaluation.json");
    const saved = JSON.parse(readFileSync(path, "utf8"));
    const calls = readFileSync(join(f.logs, "calls"), "utf8");
    if (change === "answer") {
      saved.draft.batches[0].self.output.votes[0].impact = "altered";
      writeFileSync(path, JSON.stringify(saved));
    } else {
      const root = worktreeOf(f);
      writeFileSync(
        join(root, "calc.ts"),
        "export const double = (n: number) => n * 3;",
      );
      git(root, "add", "calc.ts");
      git(root, "commit", "--amend", "--no-edit", "-q");
    }
    const stopped = assertStopped(review(f), "review-stale");
    assert.match(
      String(stopped.detail),
      change === "answer" ? /Inconsistent saved/ : /expired/,
    );
    assert.equal(readFileSync(join(f.logs, "calls"), "utf8"), calls);
    assert.equal(JSON.parse(launchFile(f)).reviews, undefined);
  });
}

for (const verify of [false, true]) {
  test(
    "resume reconsideration after independent finishes first, verification=" +
      verify,
    () => {
      const correction = testProof(
        "actual.test.ts",
        'test("negative", () => expect(double(-1)).toBe(-2));',
      );
      const initial = verify
        ? { self: { correction, valid: false, ...unresolved } }
        : { independent: unresolved };
      const finding = verify
        ? {
            ...FINDING,
            ...NEGATIVE_INPUT,
            quote: "",
            proof: testProof(
              "old.test.ts",
              'test("unrelated", () => expect(1).toBe(1));',
            ),
          }
        : undefined;
      const f = scenario({ initial, reconsider: { self: "failed" } }, finding);
      const gate = dirname(launchPathOf(f));
      writeFileSync(
        join(f.logs, "independent-first"),
        join(gate, "usage.jsonl"),
      );
      assertStopped(review(f), "review-failed");
      const { draft } = JSON.parse(
        readFileSync(join(gate, "evaluation.json"), "utf8"),
      );
      assert.deepEqual(Object.keys(draft.batches[0]), ["independent", "self"]);
      assert.deepEqual(Object.keys(draft.batches.at(-1)), ["independent"]);
      const blocked = { self: "failed", independent: "failed" };
      writeFileSync(
        join(f.logs, "assessment.json"),
        JSON.stringify({
          initial: blocked,
          verification: blocked,
          reconsider: { independent: "failed" },
        }),
      );
      reviewOut(f);
      const { stages } = panelOf(f);
      assert.deepEqual(
        stages.map((stage) => stage.phase),
        verify
          ? ["initial", "verification", "reconsider"]
          : ["initial", "reconsider"],
      );
      assert.equal(
        stages[0].votes[verify ? "self" : "independent"][0].priority,
        "pending",
      );
      assert.equal(stages.at(-1)!.votes.independent[0].priority, "required");
    },
  );
}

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

test("a sealed batch still has to match the original evaluator and stage", () => {
  const f = scenario({ initial: { independent: "failed" } });
  assertStopped(review(f), "review-failed");
  const path = join(dirname(launchPathOf(f)), "evaluation.json");
  const { draft } = JSON.parse(readFileSync(path, "utf8"));
  draft.batches[0] = { independent: draft.batches[0].self };
  const seal = sealPanel(worktreeOf(f), JSON.parse(launchFile(f)), draft);
  writeFileSync(path, JSON.stringify({ draft, seal }));
  const stopped = assertStopped(review(f), "review-stale");
  assert.match(String(stopped.detail), /independent.*token mismatch/);
  assert.equal(existsSync(path), true);
});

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

  for (const interrupted of [false, true]) {
    test(
      side +
        " resumes alone after " +
        (interrupted
          ? "interrupted proof correction"
          : "unresolved fault without proof"),
      () => {
        const bad = interrupted
          ? { correction: { ...positive, content: "" } }
          : { fault: targeted };
        const f = scenario({ initial: { [side]: bad, [peer]: privateVote } });
        const checkpoint = join(dirname(launchPathOf(f)), "evaluation.json");
        writeFileSync(join(f.logs, "check-private"), checkpoint);
        writeFileSync(
          join(f.logs, "correct-once"),
          JSON.stringify(interrupted ? "failed" : bad),
        );
        assertStopped(review(f), "review-failed");
        assert.equal(
          readFileSync(join(f.logs, "corrections"), "utf8"),
          side + " assessment\n",
        );
        assert.deepEqual(
          Object.keys(
            JSON.parse(readFileSync(checkpoint, "utf8")).draft.batches[0],
          ),
          [peer],
        );
        const calls = readFileSync(join(f.logs, "calls"), "utf8");
        writeFileSync(
          join(f.logs, "assessment.json"),
          JSON.stringify({ initial: { [peer]: "failed" } }),
        );
        reviewOut(f);
        assert.equal(readFileSync(join(f.logs, "calls"), "utf8"), calls);
        assert.equal(
          panelOf(f).stages[0].votes[peer][0].verification,
          privateVote.verification,
        );
      },
    );
  }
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

test("a saved fault can be corrected once after its missing peer returns without a proof", () => {
  const f = scenario({
    initial: { independent: { fault: targeted }, self: "failed" },
  });
  assertStopped(review(f), "review-failed");
  writeFileSync(
    join(f.logs, "assessment.json"),
    JSON.stringify({ initial: { independent: "failed" } }),
  );
  writeFileSync(
    join(f.logs, "correct-once"),
    JSON.stringify({ correction: positive, fault: targeted }),
  );
  reviewOut(f);
  assert.equal(
    readFileSync(join(f.logs, "corrections"), "utf8"),
    "independent assessment\n",
  );
  assert.deepEqual(panelOf(f).stages[1].cases[0].fault?.change, targeted);
});
