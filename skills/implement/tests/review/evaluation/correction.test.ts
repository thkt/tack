import { recordProblem } from "../../../scripts/review/history.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { effective } from "../../../scripts/review/findings.ts";
import {
  assertStopped,
  assertSucceeded,
  CLEAN,
  agree,
  fakeGh,
  ISSUE_REPLY,
  judging,
  decideFinding,
  repair,
  fakeReviewer,
  FINDING,
  commitChange,
  lastReview,
  launchFile,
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
  launchRecord,
} from "../../fixtures/launcher.ts";

import { scenario, panelOf, defective, positive } from "./fixture.ts";
useLaunchFixture();

test("the evaluator verifies a corrected toMatchObject proof, including a later relapse", () => {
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
        correction,
        ...defective,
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
    const before = readFileSync(join(f.logs, "initial"), "utf8");
    assert.equal(change(expression), "accepted");
    assert.equal(readFileSync(join(f.logs, "initial"), "utf8"), before);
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

const targeted = { path: "calc.ts", before: "n * 2", after: "n * 3" };

test("a targeted fault is checked in isolation and the original passing result survives", () => {
  const f = scenario(
    { initial: { fault: targeted } },
    { ...FINDING, quote: "", proof: positive },
  );
  assert.equal(reviewOut(f).verdict, "accepted");
  const { stages } = panelOf(f);
  assert.equal(stages[1].cases[0].fault?.result.verdict, "fails");
  assert.equal(stages[1].cases[0].check.current?.verdict, "passes");
  assert.ok(
    readFileSync(join(worktreeOf(f), "calc.ts"), "utf8").includes(
      targeted.before,
    ),
  );
  assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
});

for (const corrected of [false, true])
  test(
    "confirmation needs proof verification before repair, corrected=" +
      corrected,
    () => {
      const f = scenario(
        { initial: defective },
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
        decideFinding(
          f,
          "1-independent-1",
          "require",
          "Negative inputs must double",
        ),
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
        JSON.stringify({ initial: request }),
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
    const previous = { "1-independent-1": "open" as const };
    fakeReviewer(f, {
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
          initial: proposal,
          verification: vote,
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

test("the evaluator corrects the full batch in its session", () => {
  const f = scenario({ initial: { token: "old" } });
  writeFileSync(join(f.logs, "correct-once"), "");
  reviewOut(f);
  assert.equal(
    readFileSync(join(f.logs, "corrections"), "utf8"),
    "assessment\n",
  );
  assert.equal(panelOf(f).stages.length, 1);
});

for (const change of [{ depends_on: ["absent"] }, { duplicate: "absent" }]) {
  test(
    "a correction still checks " + JSON.stringify(change) + " and stops once",
    () => {
      const f = scenario({ initial: { quote: "" } });
      const before = launchFile(f);
      writeFileSync(join(f.logs, "correct-once"), JSON.stringify(change));
      const stopped = assertStopped(review(f), "review-failed");
      assert.match(
        String(stopped.detail),
        "duplicate" in change ? /unknown duplicate/ : /unknown dependency/,
      );
      assert.equal(
        readFileSync(join(f.logs, "corrections"), "utf8"),
        "assessment\n",
      );
      assert.equal(launchFile(f), before);
    },
  );
}

for (const change of [
  { path: "not-a-test.ts" },
  { content: "" },
  { kind: "unknown" },
]) {
  test(
    "the evaluator corrects only its invalid proof " + JSON.stringify(change),
    () => {
      const f = scenario({
        initial: { correction: { ...positive, ...change } },
      });
      writeFileSync(
        join(f.logs, "correct-once"),
        JSON.stringify({ correction: positive }),
      );
      reviewOut(f);
      assert.equal(
        readFileSync(join(f.logs, "corrections"), "utf8"),
        "assessment\n",
      );
      const [, verified] = panelOf(f).stages;
      assert.deepEqual(verified.cases[0].finding.proof, positive);
      assert.equal(verified.cases[0].check.current?.verdict, "passes");
    },
  );
}

test("the evaluator can check a proposed correction and fault together", () => {
  const f = scenario({
    initial: { fault: targeted, correction: positive },
  });
  writeFileSync(join(f.logs, "correct-once"), "");
  reviewOut(f);
  assert.equal(existsSync(join(f.logs, "corrections")), false);
  const verified = panelOf(f).stages[1].cases[0];
  assert.deepEqual(verified.finding.proof, positive);
  assert.deepEqual(verified.fault?.change, targeted);
  assert.equal(verified.check.current?.verdict, "passes");
  assert.equal(verified.fault?.result.verdict, "fails");
});

test("an invalid proof followed by a fault without proof shares one correction allowance", () => {
  const f = scenario({
    initial: { correction: { ...positive, content: "" } },
  });
  writeFileSync(
    join(f.logs, "correct-once"),
    JSON.stringify({ fault: targeted }),
  );
  const stop = assertStopped(review(f), "review-failed");
  assert.match(String(stop.detail), /1-independent-1.*fault requires a proof/);
  assert.equal(
    readFileSync(join(f.logs, "corrections"), "utf8"),
    "assessment\n",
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
    independent: {
      reply: shaped("review", [
        { ...FINDING, ...NEGATIVE_INPUT, quote: "", proof: old },
        { ...FINDING, ...QUOTED, condition: "documentation" },
      ]),
    },
  });
  writeFileSync(
    join(f.logs, "assessment.json"),
    JSON.stringify({
      initial: {
        correction,
        ...defective,
      },
    }),
  );
  reviewOut(f);
  const input = JSON.parse(readFileSync(join(f.logs, "verification"), "utf8"));
  assert.deepEqual(
    input.cases.map((c: { key: string }) => c.key),
    ["1-independent-1"],
  );
  assert.deepEqual(
    input.original.map((c: { key: string }) => c.key),
    ["1-independent-1"],
  );
  const saved = lastReview(f);
  assert.deepEqual(
    saved.required.map((item) => item.key),
    ["1-independent-1", "1-independent-2"],
  );
  assert.equal(recordProblem(worktreeOf(f), launchRecord(worktreeOf(f))), null);
});
