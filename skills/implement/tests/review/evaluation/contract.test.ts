import assert from "node:assert/strict";
import test from "node:test";
import {
  chmodSync,
  existsSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  createTempDir,
  removeTempDir,
} from "../../../../_lib/sweep-temp-dirs.ts";
import { prepareEvaluation } from "../../../scripts/review/evaluation.ts";
import {
  evaluationPrompt,
  evaluationContract,
} from "../../../scripts/prompts.ts";
import {
  type Report,
  checkAssessment,
  tokenFor,
  checkStage,
  classify,
} from "../../../scripts/review/evidence.ts";
import { finding, required, failed } from "../fixtures/evidence.ts";
import { reviewReferences } from "../../../scripts/review/findings.ts";
import { answer } from "../fixtures/answers.ts";
import { readEvaluation } from "../fixtures/evaluation.ts";

const sample = (count: number, size: number) =>
  Array.from({ length: count }, (_, i) => ({
    key: "17-self-" + i,
    log:
      Array.from({ length: size }, (_, j) => i + "/" + j + "🌳").join("") +
      " decisive " +
      i,
  }));
for (const [count, size] of [
  [1, 160000],
  [300, 600],
])
  test(
    "the evaluator recovers every tail from " +
      count +
      " oversized evaluation inputs",
    () => {
      const original = sample(count, size);
      const cases = original.map((item, i) => ({
        ...item,
        token: "case-" + i,
      }));
      assert.ok(JSON.stringify(cases).length > 1048576);
      const dir = createTempDir("evaluation-");
      try {
        const input = {
          phase: "initial",
          cases,
          tree: "t",
          base: "b",
          previous: ["earlier"],
        };
        const prepared = prepareEvaluation(dir, "context", 17, 0, input);
        assert.ok(evaluationPrompt(prepared.reference).length < 10000);
        const restored = readEvaluation(prepared.reference);
        const answers = restored.cases.map(({ key, token }) => ({
          key,
          token,
          quote_id: 0,
        }));
        assert.deepEqual(
          prepared.answers({ evaluations: answers, read_error: "" }),
          cases.map(({ key, token }) => ({ key, token, quote: "" })),
        );
        assert.deepEqual(
          restored.cases.map(({ log }: { log: string }) => log),
          original.map((item) => item.log),
        );
      } finally {
        removeTempDir(dir);
      }
    },
  );

test("the evaluator restores corrected and unchanged reports and removes the previous index", () => {
  const dir = createTempDir("evaluation-");
  try {
    const original = sample(2, 2);
    const previous = ["earlier"];
    const shared = {
      issue: "agreement",
      tree: "target",
      base: "base",
      previous,
    };
    function prepare(stage: number, phase: string) {
      const cases = original.map((item, i) => ({
        ...item,
        log: stage === 1 && i === 1 ? "corrected" : item.log,
        token: phase + i,
      }));
      const input = {
        ...shared,
        phase,
        cases,
        ...(stage ? { original } : {}),
      };
      const view = prepareEvaluation(dir, "context", 18, stage, input);
      const restored = readEvaluation(view.reference);
      const evaluations = restored.cases.map(({ key, token }) => ({
        key,
        token,
        quote_id: 0,
      }));
      const normalized = view.answers({ evaluations, read_error: "" });
      assert.deepEqual(
        {
          ...restored,
          cases: restored.cases.map((item, i) => ({
            ...item,
            token: normalized[i].token,
          })),
        },
        input,
      );
      return join(dir, view.reference.index);
    }
    const priorIndex = prepare(0, "initial");
    const current = prepare(1, "verification");
    assert.equal(existsSync(priorIndex), false);
    const rows = readFileSync(current, "utf8")
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(rows[0].before, rows[0].evidence);
    assert.notEqual(rows[1].before, rows[1].evidence);
  } finally {
    removeTempDir(dir);
  }
});

test("the evaluator rejects mismatched answers, inaccessible evidence and stale bindings", () => {
  const dir = createTempDir("evaluation-");
  try {
    const cases = sample(5, 2).map((item) => ({
      ...item,
      token: item.key,
    }));
    const input = {
      phase: "initial",
      cases,
      tree: "tree",
      base: "base",
      issue: "contract",
    };
    const view = prepareEvaluation(dir, "ctx", 17, 0, input);
    const [a, b, ...rest] = readEvaluation(view.reference).cases.map((row) => ({
      ...row,
      quote_id: 0,
    }));
    for (const evaluations of [
      [a],
      [a, a],
      [a, b, b],
      [b, a],
      [a, { ...b, token: a.token }],
    ])
      assert.throws(
        () =>
          view.answers({
            evaluations: [...evaluations, ...rest],
            read_error: "",
          }),
        /evaluations|stale evidence/,
      );
    const reply = { evaluations: [a, b, ...rest], read_error: "" };
    assert.throws(
      () => view.answers({ ...reply, read_error: "case B line 8 truncated" }),
      /case B line 8 truncated/,
    );
    for (const change of [
      { issue: "new" },
      { lines: { 1: "another agreement" } },
      { base: "new" },
      { tree: "new" },
      { phase: "verification" },
      { cases: cases.with(1, { ...cases[1], log: "other" }) },
    ]) {
      const next = prepareEvaluation(dir, "ctx", 17, 0, {
        ...input,
        ...change,
      });
      assert.throws(() => next.answers(reply), /stale evidence/);
    }
    for (const [round, stage] of [
      [18, 0],
      [17, 1],
    ] as const) {
      const next = prepareEvaluation(dir, "ctx", round, stage, input);
      assert.throws(() => next.answers(reply), /stale evidence/);
    }
    const rebuilt = prepareEvaluation(dir, "ctx", 17, 0, input);
    assert.equal(rebuilt.reference.index, view.reference.index);
    const index = join(dir, rebuilt.reference.index);
    const rows = readFileSync(index, "utf8")
      .split("\n")
      .map((line) => JSON.parse(line));
    const file = join(dir, rows[0].evidence);
    assert.equal(statSync(file).mode & 0o222, 0);
    unlinkSync(index);
    assert.throws(() => rebuilt.answers(reply), /index: missing or altered/);
    const recovered = prepareEvaluation(dir, "ctx", 17, 0, input);
    assert.equal(recovered.reference.index, view.reference.index);
    assert.equal(recovered.answers(reply).length, 5);
    chmodSync(file, 0o600);
    writeFileSync(file, readFileSync(join(dir, rows[1].evidence)));
    chmodSync(file, 0o400);
    assert.throws(
      () => recovered.answers(reply),
      /17-self-0: missing or altered/,
    );
    assert.throws(
      () => prepareEvaluation(dir, "ctx", 17, 0, input),
      /altered evidence/,
    );
  } finally {
    removeTempDir(dir);
  }
});

test(
  "rounds 17 and 18 fit by reference even with distinct scope lines or repeated originals",
  { timeout: 60000 },
  () => {
    const limit = 1_048_576;
    for (const round of [17, 18]) {
      const scope =
        round === 17
          ? Array.from({ length: 150000 }, (_, i) => ({
              file: "price-" + i,
              line: i,
              end_line: i + 1,
              text: "retail(" + i + ")",
            }))
          : [];
      const original = sample(round === 17 ? 9 : 11, round === 17 ? 1 : 6200);
      const cases = original.map((report, i) => ({
        ...report,
        token: "initial" + i,
      }));
      const initial = { phase: "initial", scope, cases };
      assert.equal(JSON.stringify(initial).length > limit, round === 17);
      const dir = createTempDir("evaluation-");
      try {
        const input =
          round === 17
            ? initial
            : {
                ...initial,
                phase: "verification",
                original,
              };
        assert.ok(JSON.stringify(input).length > limit);
        const view = prepareEvaluation(dir, "ctx", round, 0, input);
        assert.ok(evaluationPrompt(view.reference).length < limit);
        const read = readEvaluation(view.reference);
        const answers = view.answers({
          evaluations: read.cases.map((row) => ({ ...row, quote_id: 0 })),
          read_error: "",
        });
        assert.deepEqual(
          { ...read, cases: answers },
          { ...input, cases: cases.map((row) => ({ ...row, quote: "" })) },
        );
      } finally {
        removeTempDir(dir);
      }
    }
  },
);

test("five rows identify the first broken reference without replacing it", () => {
  const dir = createTempDir("evaluation-");
  try {
    const cases = sample(5, 2).map((item) => ({
      ...item,
      token: item.key,
    }));
    const view = prepareEvaluation(dir, "ctx", 17, 0, {
      phase: "initial",
      cases,
    });
    const evaluations = readEvaluation(view.reference).cases.map((row) => ({
      ...row,
      quote_id: 0,
    }));
    const check = (evaluations: unknown[]) =>
      view.answers({ evaluations, read_error: "" });
    assert.throws(() => check(evaluations.toReversed()), /order.*17-self-0/);
    assert.throws(
      () => check(evaluations.toSpliced(2, 1)),
      /missing.*17-self-2/,
    );
    assert.throws(
      () => check([...evaluations, evaluations[4]]),
      /duplicate.*17-self-4/,
    );
    assert.throws(
      () =>
        check(evaluations.toSpliced(4, 1, { ...evaluations[4], token: "old" })),
      /token.*17-self-4/,
    );
    assert.equal(check(evaluations).length, 5);
  } finally {
    removeTempDir(dir);
  }
});

test("an evaluation cannot substitute arbitrary text or select an unknown citation", () => {
  const dir = createTempDir("evaluation-");
  try {
    const view = prepareEvaluation(dir, "ctx", 1, 0, {
      phase: "initial",
      lines: { 1: "valid" },
      cases: [{ key: "case", token: "token" }],
    });
    const [row] = readEvaluation(view.reference).cases;
    for (const quote_id of [-1, 2, 1.5, "1", undefined])
      assert.throws(
        () =>
          view.answers({
            read_error: "",
            evaluations: [{ ...row, quote_id, quote: "valid" }],
          }),
        /quote_id/,
      );
  } finally {
    removeTempDir(dir);
  }
});

const report: Report = {
  key: "1-self-1",
  origin: "required",
  side: "self",
  finding,
  check: {
    treatment: "quoted",
    quote_valid: true,
    current: failed,
    base: failed,
  },
};

test("a single executable case needs only applicable answers and keeps its verdict after verification", () => {
  const input = { cases: [report], waivers: [], confirmations: [] };
  for (const phase of ["initial", "verification"] as const) {
    const { schema, defaults } = evaluationContract({ ...input, phase });
    const fields = schema.properties.evaluations.items.anyOf.find((v) =>
      v.properties.judgment.enum.includes("agreement"),
    )!;
    assert.equal(fields.additionalProperties, false);
    assert.ok("judgment" in fields.properties);
    for (const removed of ["priority", "valid", "support", "current", "base"])
      assert.ok(!(removed in fields.properties));
    const dir = createTempDir("evaluation-");
    try {
      const view = prepareEvaluation(dir, "ctx", 1, 0, {
        phase,
        lines: { 1: "other", 2: "1. Keep this number" },
        cases: [
          {
            ...report,
            token: tokenFor("ctx", phase, report),
          },
        ],
      });
      const token = readEvaluation(view.reference).cases[0].token;
      const compact = {
        key: report.key,
        token,
        quote_id: 2,
        judgment: "agreement",
        ...finding.evidence,
        verification: "Checked read(null) against the issue",
        ...(phase === "initial"
          ? {
              correction: { kind: "none", path: "", content: "", rule: "" },
              fault: { path: "", before: "", after: "" },
            }
          : {}),
      };
      assert.deepEqual(fields.required.toSorted(), Object.keys(compact).sort());
      const answers = view.answers(
        { read_error: "", evaluations: [compact] },
        defaults,
      );
      assert.deepEqual(
        checkAssessment(
          answers,
          { phase, cases: [report] },
          "ctx",
          ["1. Keep this number"],
          [],
          [],
        ),
        [],
      );
      assert.equal(answers[0].quote, "1. Keep this number");
      assert.ok(!("quote_id" in answers[0]));
      assert.equal(answers[0].judgment, "agreement");
    } finally {
      removeTempDir(dir);
    }
  }
});

test("reassessment retains applicable human decisions, prior links and unmeasured comparisons", () => {
  const prior = {
    ...report,
    prior_candidates: ["old"],
    prior_dependencies: ["watched"],
    finding: { ...finding, proof: { ...finding.proof, kind: "none" } },
  };
  const input = {
    phase: "initial" as const,
    cases: [prior],
    waivers: [{ key: "old" }],
    confirmations: [{ key: report.key }],
  };
  const variants = evaluationContract({
    ...input,
    cases: [prior, { ...report, key: "second" }],
  }).schema.properties.evaluations.items.anyOf;
  assert.deepEqual(variants.flatMap((v) => v.properties.judgment.enum).sort(), [
    "agreement",
    "human-decision",
    "invalid-proof",
    "optional",
    "regression",
  ]);
  for (const { properties, required } of variants) {
    for (const key of ["waivers", "duplicate", "separation", "depends_on"])
      assert.ok(required.includes(key), key);
    for (const judgment of properties.judgment.enum) {
      assert.equal(required.includes("comparison"), judgment === "regression");
      assert.equal(
        required.includes("question"),
        judgment === "human-decision",
      );
      assert.equal(
        required.includes("question_answered"),
        judgment === "human-decision",
      );
      assert.equal(
        required.includes("missing"),
        ["invalid-proof", "human-decision"].includes(judgment),
      );
    }
  }
});

test("required assessments explain the missing evidence and retain supported judgments", () => {
  const measured = structuredClone(report);
  const validate = (
    choice: Partial<ReturnType<typeof answer>>,
    confirmed = false,
  ) => {
    const vote = answer(
      { ...measured, token: tokenFor("ctx", "initial", measured) },
      { ...required, ...choice },
    );
    return checkAssessment(
      [vote],
      { cases: [measured], phase: "initial" },
      "ctx",
      [finding.quote],
      [],
      confirmed ? [{ key: report.key, round: 1 }] : [],
    );
  };
  const pending = {
    judgment: "human-decision",
    question: "Which result applies?",
    question_answered: true,
  } as const;
  assert.deepEqual(validate(pending, true), []);
  assert.throws(
    () => validate(pending),
    /1-self-1: Set question_answered to false/,
  );
  assert.throws(
    () =>
      validate({ ...pending, judgment: "invalid-proof", question: "" }, true),
    /question_answered/,
  );
  assert.deepEqual(validate({}), []);
  assert.throws(() => validate({ impact: "" }), /1-self-1: impact/);
  assert.throws(() => validate({ quote: "partial" }), /1-self-1: quote/);
  assert.throws(
    () => validate({ question: "unexpected" }),
    /1-self-1: question/,
  );
  assert.throws(() => validate({ key: "other" }), /1-self-1: stale evidence/);

  assert.throws(
    () =>
      validate({
        waivers: [{ round: 1, key: "1-self-1", reason: "invented" }],
      }),
    /1-self-1: missing or invalid waiver reference/,
  );
  assert.throws(
    () => validate({ quote: "" }),
    /1-self-1.*missing agreement quote/,
  );
  assert.throws(
    () => validate({ missing: ["unknown"] }),
    /1-self-1.*missing evidence/,
  );
  assert.throws(
    () => validate({ judgment: "regression" }),
    /1-self-1.*base.*current/,
  );
  for (const field of ["base", "current"]) {
    const comparison = {
      method: "execution-path" as const,
      base: "passes",
      current: "fails",
      [field]: "",
    };
    assert.throws(
      () => validate({ judgment: "regression", comparison }),
      new RegExp("1-self-1.*missing " + field),
    );
  }
  assert.deepEqual(validate({ quote: "" }, true), []);
  Object.assign(measured.check, { base: { verdict: "passes", output: "ok" } });
  assert.deepEqual(validate({ judgment: "regression" }), []);
  measured.check.current = { verdict: "passes", output: "ok" };
  assert.throws(() => validate({}), /passing proof/);
  assert.throws(
    () => validate({ judgment: "regression" }),
    /regression needs base passing/,
  );
});

test("dependencies may point forward but duplicates must refer to earlier cases", () => {
  const cases = ["first", "second"].map((key) => ({
    key,
    origin: "required" as const,
    side: "self" as const,
    finding,
    check: {
      treatment: "quoted" as const,
      quote_valid: true,
      current: failed,
      base: failed,
    },
  }));
  const evaluations = cases.map((report) =>
    answer({ ...report, token: tokenFor("ctx", "initial", report) }, required),
  );
  const validate = () =>
    checkAssessment(
      evaluations,
      { cases, phase: "initial" },
      "ctx",
      [finding.quote],
      [],
      [],
    );
  evaluations[0].depends_on = ["second"];
  evaluations[1].duplicate = "first";
  assert.deepEqual(validate(), []);
  evaluations[0].duplicate = "second";
  assert.throws(validate, /unknown duplicate/);
  evaluations[0].duplicate = "first";
  assert.throws(validate, /unknown duplicate/);
  evaluations[0].duplicate = "";
  evaluations[0].depends_on = ["missing"];
  assert.throws(validate, /unknown dependency/);
});

test("only one agreed waiver with unchanged measured verdicts may carry", () => {
  const report: Report = {
    key: "3-self-1",
    origin: "new" as const,
    side: "self" as const,
    finding,
    check: {
      treatment: "quoted" as const,
      quote_valid: true,
      current: failed,
      base: failed,
    },
  };
  const token = tokenFor("ctx", "initial", report);
  const key = "1-self-1";
  const reason = "only mocks encounter this condition";
  const history = [1, 2].map((round) => ({
    round,
    issue_digest: "d",
    pending: [
      {
        key,
        ...finding,
        current: { ...failed, verdict: "fails" },
        base: failed,
      },
    ],
    self: { verified: "read(null) returned 1" },
    independent: { verified: "found no production calls" },
    decisions: [{ key, judgment: "waive", reason }],
  }));
  const refs = reviewReferences(history, "d").waivers;
  assert.deepEqual(
    refs.map((r) => [r.round, r.key, r.reason]),
    [
      [1, key, reason],
      [2, key, reason],
    ],
  );
  assert.deepEqual(refs[0].verified, [
    "read(null) returned 1",
    "found no production calls",
  ]);
  assert.deepEqual(refs[0].target, history[0].pending[0]);
  const choices = [1, 2].map((round) => ({
    round,
    key,
    reason: "same counterexample",
  }));
  const stage = {
    phase: "initial" as const,
    cases: [report],
    evaluations: [answer({ ...report, token })],
  };
  const check = () => checkStage(stage, "ctx", [finding.quote], refs);
  check();
  assert.equal(classify(stage)[0].inherited, undefined);
  stage.evaluations[0].waivers = [choices[0]];
  check();
  assert.deepEqual(classify(stage)[0].inherited, {
    round: 1,
    key: "1-self-1",
  });
  const rejected = choices.map((choice) => ({ ...choice, applies: false }));
  stage.evaluations[0].waivers = rejected.slice(0, 1);
  assert.throws(check, /invalid waiver reference/);
  stage.evaluations[0].waivers = rejected;
  assert.throws(check, /invalid waiver reference/);
  stage.evaluations[0].waivers = choices;
  assert.throws(check, /waiver/);
  stage.evaluations[0].waivers = [{ ...choices[0], round: 4 }];
  assert.throws(check, /invalid waiver reference/);
  stage.evaluations[0].waivers = [choices[0]];
  refs[0].target.current = { verdict: "passes", output: "ok" };
  assert.throws(
    check,
    /3-self-1: waiver 1-self-1 current verdict changed: passes -> fails/,
  );
  refs[0].target.current = failed;
  report.check.base = {
    verdict: "unrunnable",
    reason: "no-testcase",
    output: "",
  };
  const updated = { ...report, token: tokenFor("ctx", "initial", report) };
  stage.evaluations[0] = answer(updated, { waivers: [choices[0]] });
  assert.throws(
    check,
    /waiver 1-self-1 base verdict changed: fails -> unrunnable \(no-testcase\)/,
  );
});
