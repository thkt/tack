import assert from "node:assert/strict";
import test from "node:test";
import {
  captureFailedPrompt,
  checkFailedPrompt,
  commitMessageOf,
  continuePrompt,
  evaluationPrompt,
  promptFor,
  repairPrompt,
  rereadPrompt,
  resumePrompt,
  reportSchema,
  reportOf,
  reviewPrompts,
} from "../scripts/prompts.ts";

const ISSUE = 7;
const BASE = "b".repeat(40);
const NOT_DONE =
  "HEAD of the worktree /w is 1234567, which is neither the commit to stack the change on nor a single commit on top of it.";
const TEXT = { title: "[Feature] Add it's flag", body: "Body." };
const launch = { issue: ISSUE, repository: "o/r", base: BASE };
const { self, independent } = reviewPrompts(launch, TEXT);
const followup = reviewPrompts(launch, TEXT, { judged: [{}] }).self.prompt;
const CAPTURE_TOKENS = ["capture.spec", "CAPTURE_OUTPUT", "capture-media"];

const changingPrompts: [string, string][] = [
  ["implement", promptFor(ISSUE, "o/r", TEXT)],
  ["resume", resumePrompt(ISSUE, "o/r", TEXT, BASE)],
  ["repair", repairPrompt(ISSUE, BASE, "{}")],
  ["reread", rereadPrompt(ISSUE, "o/r", TEXT, BASE)],
  ["continue", continuePrompt(ISSUE, "o/r", BASE, NOT_DONE)],
  [
    "capture",
    captureFailedPrompt({
      issue: ISSUE,
      repository: "o/r",
      base: BASE,
      exit_code: 1,
      log_tail: "",
    }),
  ],
  [
    "check",
    checkFailedPrompt({
      issue: ISSUE,
      repository: "o/r",
      base: BASE,
      command: "npm run check:feedback",
      exitCode: 1,
      logTail: "",
    }),
  ],
];

test("both reviewers require equivalent fault detection for test removal even on re-review", () => {
  const next = reviewPrompts(launch, TEXT, { judged: [{}] });
  for (const { prompt } of [self, independent, next.self, next.independent]) {
    assert.match(
      prompt,
      /test removal.*remaining test and assertion.*same fault.*same conditions/,
    );
    assert.match(prompt, /break the behavior to verify detection/);
    assert.match(prompt, /base commit.*introduced.*pre-existing/);
    assert.match(prompt, /trigger.*impact/);
    assert.match(prompt, /Choose the quote_id/);
  }
});

test("implementation and both reviews check the agreed outcome and counterexample even after checks pass", () => {
  for (const prompt of [
    ...changingPrompts.map(([, prompt]) => prompt),
    self.prompt,
    independent.prompt,
    followup,
  ]) {
    assert.match(
      prompt,
      /user-visible outcome.*agreed counterexample.*unverified/,
    );
  }
});

test("implementation reports request capture explicitly and reject incomplete summaries", () => {
  const report = {
    outside: "完了",
    cannot_reach: "該当なし",
    better_approach: "別案",
  };
  assert.deepEqual(
    reportSchema.required.toSorted(),
    [...Object.keys(report), "capture_required"].sort(),
  );
  assert.equal(reportSchema.additionalProperties, false);
  for (const capture_required of [true, false]) {
    const current = { ...report, capture_required };
    assert.deepEqual(reportOf(current), current);
  }
  assert.equal(reportOf(report), null);
  assert.equal(reportOf(JSON.stringify(report)), null);
  for (const malformed of [
    null,
    {},
    { ...report, capture_required: "false" },
    { ...report, outside: 1 },
    { ...report, extra: true },
    { ...report, better_approach: null },
  ])
    assert.equal(reportOf(malformed), null);
  for (const [name, prompt] of changingPrompts) {
    assert.ok(!prompt.includes("## What the Issue cannot reach"));
    assert.equal(
      prompt.includes("Keep earlier decisions"),
      !name.startsWith("implement") && name !== "resume",
      name,
    );
  }
});

test("the commit message is the Issue title followed by the Issue number", () => {
  assert.equal(commitMessageOf(12, "Title"), "Title (#12)");
});

for (const [name, prompt] of changingPrompts) {
  test(`the ${name} prompt carries no git command that stages or commits`, () => {
    assert.ok(!prompt.includes("git commit"), prompt);
    assert.ok(!prompt.includes("git add"), prompt);
  });

  test(`the ${name} prompt assigns focused type checking to the worker and leaves check:feedback and commits to launch.ts`, () => {
    assert.match(prompt, /bun check --no-script --no-follow-imports/);
    assert.ok(prompt.includes("Do not commit."), prompt);
    assert.ok(
      prompt.includes(
        "Only after acceptance does it run the repository's `check:feedback` script",
      ),
      prompt,
    );
    assert.match(prompt, /bun\.lock.*package-lock\.json/);
    assert.ok(prompt.includes("commit the accepted tree"), prompt);
    assert.ok(prompt.includes("Do not push or open a pull request."), prompt);
  });

  test(`the ${name} prompt has no done_gate step and no commit step`, () => {
    assert.ok(!prompt.includes("done_gate"), prompt);
    const steps = prompt.split("\n").filter((line) => /^\d+\. /.test(line));
    assert.ok(steps.length > 0, prompt);
    assert.ok(
      steps.every((line) => !line.includes("Commit the change")),
      prompt,
    );
  });

  test(`the ${name} prompt asks the reply for what git status --short and git rev-parse HEAD printed`, () => {
    assert.ok(
      prompt.includes(
        "what `git status --short` and `git rev-parse HEAD` printed",
      ),
      prompt,
    );
  });
}

test("the continue prompt carries the not-done detail that launch.ts judged", () => {
  const prompt = continuePrompt(ISSUE, "o/r", BASE, NOT_DONE);
  assert.ok(prompt.includes(NOT_DONE), prompt);
  assert.ok(!prompt.includes("before you committed"), prompt);
});

test("the check prompt names the command and the exit code and puts the output tail between the markers", () => {
  const prompt = checkFailedPrompt({
    issue: ISSUE,
    repository: "o/r",
    base: BASE,
    command: "bun run check:feedback",
    exitCode: 2,
    logTail: "lint failed\nat a.ts:3",
  });
  assert.ok(prompt.includes("`bun run check:feedback`"), prompt);
  assert.ok(prompt.includes("exit code 2"), prompt);
  assert.ok(
    prompt.includes(
      "\nCHECK_OUTPUT_BEGIN\nlint failed\nat a.ts:3\nCHECK_OUTPUT_END\n",
    ),
    prompt,
  );
  const timedOut = checkFailedPrompt({
    issue: ISSUE,
    repository: "o/r",
    base: BASE,
    command: "npm run check:feedback",
    exitCode: null,
    logTail: "",
  });
  assert.ok(timedOut.includes("did not end with an exit code"), timedOut);
  const joined = checkFailedPrompt({
    issue: ISSUE,
    repository: "o/r",
    base: BASE,
    joined: true,
    logTail: "failure in joined tests",
  });
  assert.match(joined, /failure in joined tests/);
  const [notice] = joined.split("CHECK_OUTPUT_BEGIN");
  assert.match(notice, /joined tests failed/);
  assert.doesNotMatch(notice, /exit code|check:feedback.*exited/);
});

test("both reviewers use the Issue's verification methods and keep pending CI distinct from evidence", () => {
  for (const { prompt } of [self, independent]) {
    assert.match(prompt, /each done condition.*methods? .*Issue/);
    assert.match(prompt, /check.*test.*fail if/i);
    assert.match(prompt, /capture.*media/i);
    assert.match(prompt, /CI.*workflow.*unverified/);
    assert.doesNotMatch(prompt, /each done condition .*has a test/);
  }
});

test("the self-review and independent-review prompts forbid the commit and carry no commit command", () => {
  for (const { prompt } of [self, independent]) {
    assert.ok(prompt.includes("Do not commit."), prompt);
    assert.ok(!prompt.includes("git commit"), prompt);
  }
});

test("capture setup belongs to the coordinating agent", () => {
  const prompt = promptFor(ISSUE, "o/r", TEXT);
  for (const token of CAPTURE_TOKENS) assert.ok(!prompt.includes(token), token);
  assert.match(prompt, /coordinating agent handles screen capture/);
});

test("the repair prompt and the earlier-findings paragraph explain basis, quote, proof and scope", () => {
  for (const prompt of [repairPrompt(ISSUE, BASE, "{}"), followup]) {
    for (const word of [
      "`basis`",
      "`quote`",
      "`proof`",
      "`quoted`",
      "`proven`",
      "`in-scope`",
      "`in_scope`",
      "`out_of_scope`",
      "innermost function",
      "you do not have to fix them",
    ])
      assert.ok(prompt.includes(word), `${word} in ${prompt}`);
  }
});

test("the repair prompt says an in-scope finding is judged by the scope found again, whatever remains out of scope", () => {
  const prompt = repairPrompt(ISSUE, BASE, "{}");
  for (const phrase of [
    "For a finding whose `basis` is `in-scope`, launch.ts finds again the lines the change added or changed",
    "Matches outside them (`out_of_scope`) do not change the judgment",
  ]) {
    assert.ok(prompt.includes(phrase), phrase);
  }
});

test("both reviewers separate evidence and prioritize repairs while allowing new examples", () => {
  for (const { prompt } of [self, independent]) {
    for (const text of [
      "Both reviewers assess every candidate independently",
      "both versions",
      "occurrence",
      "expected",
      "observed",
      "impact",
      "prioritize the previous fixes",
      "new counterexamples",
      "matches syntax only",
      "do not alone establish a violation",
    ])
      assert.ok(prompt.includes(text), text);
    assert.match(prompt, /scope-unrunnable.*in-scope.*fails-on-both/s);
  }
});

test("the self-review prompt carries the Issue between the markers", () => {
  assert.ok(
    self.prompt.includes(
      `\nISSUE_TEXT_BEGIN\n${TEXT.title}\n\n${TEXT.body}\nISSUE_TEXT_END`,
    ),
  );
});

test("the review prompt requests a citation ID and proof and names each treatment", () => {
  const prompt = self.prompt;
  assert.ok(!prompt.includes("`required`"), prompt);
  const words = [
    "quote_id",
    "`proof`",
    "`bun test ./<path>`",
    "`ast-grep scan --rule`",
  ];
  for (const word of words) assert.ok(prompt.includes(word), word);
  assert.ok(!prompt.includes("$TMPDIR"), prompt);
  assert.ok(prompt.includes("launch.ts runs every proof itself."), prompt);
  assert.ok(!prompt.includes("temporary copy"), prompt);
  for (const treatment of [
    "unproven",
    "not-shown",
    "current-unrunnable",
    "proven",
    "scope-unrunnable",
    "in-scope",
    "fails-on-both",
    "out-of-scope",
    "base-unrunnable",
  ])
    assert.ok(prompt.includes(`\`${treatment}\``), treatment);
});

test("the review prompt gives the --timeout of a test proof and says a proof past that limit is unrunnable for timeout", () => {
  const prompt = self.prompt;
  assert.match(prompt, /`bun test \.\/<path>` with `--timeout=\d+`/);
  assert.match(prompt, /unrunnable.*`timeout`/);
});

test("the repair prompt says launch.ts runs a test or ast-grep proof again, asks to keep the test proof at its path, and explains a launch reopening", () => {
  const prompt = repairPrompt(ISSUE, BASE, "{}");
  for (const word of [
    "runs the recorded `proof` again",
    "at the same `path`",
    "Do not keep the rule of an `ast-grep` proof",
    "`side` is `launch`",
  ]) {
    assert.ok(prompt.includes(word), `${word} in ${prompt}`);
  }
});

const resumingPrompts: [string, string][] = [
  ["repair", repairPrompt(ISSUE, BASE, "{}")],
  [
    "check",
    checkFailedPrompt({
      issue: ISSUE,
      repository: "o/r",
      base: BASE,
      command: "bun run check:feedback",
      exitCode: 1,
      logTail: "",
    }),
  ],
  ["continue", continuePrompt(ISSUE, "o/r", BASE, NOT_DONE)],
  [
    "capture",
    captureFailedPrompt({
      issue: ISSUE,
      repository: "o/r",
      base: BASE,
      exit_code: 1,
      log_tail: "",
    }),
  ],
  ["reread", rereadPrompt(ISSUE, "o/r", TEXT, BASE)],
];

for (const [name, prompt] of resumingPrompts) {
  test(`the ${name} prompt forbids the changes that silence a proof and says launch.ts stops the run on them`, () => {
    for (const word of [
      "`ast-grep-ignore`",
      "`preload`",
      "`sgconfig.yml`",
      "`.gitattributes`",
      "`.ignore`",
      "`.skipIf`",
      "`.todoIf`",
      "stops the run",
    ]) {
      assert.ok(prompt.includes(word), `${word} in ${prompt}`);
    }
  });
}

test("the explanation of basis separates a proven test proof from a proven ast-grep proof", () => {
  assert.ok(
    followup.includes(
      "whose `test` proof fails on the current tree and passes on the base commit",
    ),
    followup,
  );
  assert.ok(
    followup.includes(
      "whose `ast-grep` proof has on the current tree a match that the base commit does not have",
    ),
    followup,
  );
});

test("both reviewers revisit pending inputs without inheriting a conclusion or a previous judgment task", () => {
  const pending = [
    {
      key: "1-self-2",
      condition: "end precedes start",
      location: "ranges.ts:5",
      action: "reverse everything",
      question: "private question",
    },
  ];
  const review = reviewPrompts(launch, TEXT, { pending });
  assert.equal(review.keys, null);
  for (const { prompt } of [review.self, review.independent]) {
    assert.match(prompt, /end precedes start/);
    assert.match(prompt, /ranges.ts:5/);
    assert.doesNotMatch(prompt, /reverse everything|private question/);
  }
});

test("both assessors reserve separation for resolving a prior duplicate or candidate", () => {
  for (const side of ["self", "independent"]) {
    const prompt = evaluationPrompt(side, {});
    assert.match(
      prompt,
      /only when prior_duplicate exists or prior_candidates is nonempty/,
    );
    assert.match(prompt, /Never set both duplicate and separation/);
    assert.match(prompt, /new cases without prior links, set separation to ""/);
  }
});

test("both reviewers receive only the agreed citable lines as ID choices", () => {
  const text = {
    title: "test",
    body: "## 範囲外\n- excluded\n## 完了条件\n- [ ] first\n- second",
  };
  const { self, independent, lines } = reviewPrompts(launch, text);
  assert.deepEqual(lines, { 1: "[ ] first", 2: "second" });
  for (const reviewer of [self, independent])
    assert.ok(reviewer.prompt.includes(JSON.stringify(lines)));
});

test("review and assessment defer launcher checks without dismissing defects", () => {
  for (const [side, review] of [
    ["self", self],
    ["independent", independent],
  ] as const) {
    const assessment = evaluationPrompt(side, {});
    for (const prompt of [review.prompt, assessment]) {
      assert.match(
        prompt,
        /launcher.*check:feedback.*after.*acceptance.*before commit/i,
      );
      assert.match(prompt, /never.*result.*absence/i);
      assert.match(prompt, /configuration.*tests.*failures/i);
    }
    assert.match(review.prompt, /Do not .*rerun.*writ/);
    assert.doesNotMatch(review.prompt, /run the targeted tests/i);
    assert.match(assessment, /pending.*human decision/i);
    assert.match(assessment, /launcher result.*optional.*support none/i);
  }
});
