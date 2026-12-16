/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { designCriteria } from "../../_lib/design.ts";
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
  reportOf,
  reviewPrompts,
} from "../scripts/prompts.ts";

const ISSUE = 7;
const BASE = "b".repeat(40);
const NOT_DONE = "HEAD of the worktree /w is 1234567, which is neither the commit to stack the change on nor a single commit on top of it.";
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
  ["capture", captureFailedPrompt({ issue: ISSUE, repository: "o/r", base: BASE, how: "with exit code 1", logTail: "" })],
  ["check", checkFailedPrompt({ issue: ISSUE, repository: "o/r", base: BASE, command: "npm run check:feedback", exitCode: 1, logTail: "" })],
];

test("every implementation turn receives only the short design principles relevant to the Issue and change", () => {
  for (const [name, prompt] of changingPrompts) {
    for (const { principle, condition, evidence } of Object.values(designCriteria)) {
      assert.ok(prompt.includes(principle), name + ": " + principle);
      assert.ok(!prompt.includes(condition), name + ": " + condition);
      assert.ok(!prompt.includes(evidence), name + ": " + evidence);
    }
    assert.ok(!prompt.includes("Check the selected files"), name);
  }
});

test("both reviewers compare every design condition with the base and require its evidence even on re-review", () => {
  const next = reviewPrompts(launch, TEXT, { judged: [{}] });
  for (const { prompt } of [self, independent, next.self, next.independent]) {
    for (const { condition, evidence } of Object.values(designCriteria)) {
      assert.ok(prompt.includes(condition), condition);
      assert.ok(prompt.includes(evidence), evidence);
    }
    assert.match(prompt, /base commit.*introduced.*pre-existing/);
    assert.match(prompt, /trigger.*impact/);
    assert.match(prompt, /principle alone.*quote.*proof/);
  }
});

test("implementation and both reviews check the agreed outcome and counterexample even after checks pass", () => {
  for (const prompt of [...changingPrompts.map(([, prompt]) => prompt), self.prompt, independent.prompt, followup]) {
    assert.match(prompt, /user-visible outcome.*agreed counterexample.*unverified/);
  }
});

const REPORT_SECTIONS =
  "End the reply with two sections, under the exact headings `## What the Issue cannot reach` and `## A better approach`. The first holds what you found that the Issue as written cannot reach. The second holds an approach that serves the Issue's purpose better than the method the Issue names. Before you put an item in either section, ask whether resolving it requires rewriting the Issue's purpose, premise, scope, completion conditions, or method. If it does, write the item: name the part of the Issue it concerns, and what you observed during this work that shows it. Leave out what you only suspect. If it can be decided inside the Issue, it does not belong in these sections; list it with the decisions the Issue does not state. Write anything of this kind only in these two sections, nowhere else in the reply. When a section has no item, write `none` under it. `none` is the usual answer.";

const EARLIER_ITEMS = "Include the items from your earlier turns that still hold.";

test("the implement and resume prompts ask for the two report sections without the earlier-turn sentence", () => {
  for (const prompt of [promptFor(ISSUE, "o/r", TEXT), resumePrompt(ISSUE, "o/r", TEXT, BASE)]) {
    assert.ok(prompt.includes(REPORT_SECTIONS), prompt);
    assert.ok(!prompt.includes(EARLIER_ITEMS), prompt);
  }
});

test("the repair, reread, continue, capture, and check prompts ask for the two report sections followed by the earlier-turn sentence", () => {
  for (const [name, prompt] of changingPrompts.filter(([name]) => !name.startsWith("implement") && name !== "resume")) {
    assert.ok(prompt.includes(`${REPORT_SECTIONS} ${EARLIER_ITEMS}`), name);
  }
});

test("reportOf reads the sections under the last pair of headings and the text before the first heading", () => {
  const none = { cannot_reach: "none", better_approach: "none", outside: "done" };
  assert.deepEqual(reportOf("done\n\n## What the Issue cannot reach\nnone\n\n## A better approach\nnone"), none);
  assert.deepEqual(reportOf("done\r\n\r\n  ## What the Issue cannot reach  \r\nnone\r\n## A better approach\t\r\nnone\r\n"), none);
  assert.deepEqual(
    reportOf(
      "first\n\n## What the Issue cannot reach\nold limit\n\n## A better approach\nold idea\n\nsecond\n\n## What the Issue cannot reach\nnew limit\n\n## A better approach\nnew idea\n\nlater turn",
    ),
    { cannot_reach: "new limit", better_approach: "new idea\n\nlater turn", outside: "first" },
  );
  assert.equal(reportOf("## What the Issue cannot reach\na\n\n## A better approach\nb")?.outside, "");
});

test("reportOf returns null when a heading is missing or the headings are in the wrong order", () => {
  for (const reply of [
    "## A better approach\nb\n\n## What the Issue cannot reach\na",
    "done\n\n## What the Issue cannot reach\na",
    "done\n\n## A better approach\nb",
    "done",
  ]) {
    assert.equal(reportOf(reply), null, reply);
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

  test(`the ${name} prompt forbids the commit, push, and pull requests, and says launch.ts runs check:feedback and commits after the turn`, () => {
    assert.ok(prompt.includes("Do not commit."), prompt);
    assert.ok(prompt.includes("launch.ts runs the repository's `check:feedback` script"), prompt);
    assert.match(prompt, /bun\.lock.*package-lock\.json/);
    assert.ok(prompt.includes("commits the change in this worktree"), prompt);
    assert.ok(prompt.includes("Do not push or open a pull request."), prompt);
  });

  test(`the ${name} prompt has no done_gate step and no commit step`, () => {
    assert.ok(!prompt.includes("done_gate"), prompt);
    const steps = prompt.split("\n").filter((line) => /^\d+\. /.test(line));
    assert.ok(steps.length > 0, prompt);
    assert.ok(steps.every((line) => !line.includes("Commit the change")), prompt);
  });

  test(`the ${name} prompt asks the reply for what git status --short and git rev-parse HEAD printed`, () => {
    assert.ok(prompt.includes("what `git status --short` and `git rev-parse HEAD` printed"), prompt);
  });
}

test("the continue prompt carries the not-done detail that launch.ts judged", () => {
  const prompt = continuePrompt(ISSUE, "o/r", BASE, NOT_DONE);
  assert.ok(prompt.includes(NOT_DONE), prompt);
  assert.ok(!prompt.includes("before you committed"), prompt);
});

test("the check prompt names the command and the exit code and puts the output tail between the markers", () => {
  const prompt = checkFailedPrompt({ issue: ISSUE, repository: "o/r", base: BASE, command: "bun run check:feedback", exitCode: 2, logTail: "lint failed\nat a.ts:3" });
  assert.ok(prompt.includes("`bun run check:feedback`"), prompt);
  assert.ok(prompt.includes("exit code 2"), prompt);
  assert.ok(prompt.includes("\nCHECK_OUTPUT_BEGIN\nlint failed\nat a.ts:3\nCHECK_OUTPUT_END\n"), prompt);
  const timedOut = checkFailedPrompt({ issue: ISSUE, repository: "o/r", base: BASE, command: "npm run check:feedback", exitCode: null, logTail: "" });
  assert.ok(timedOut.includes("did not end with an exit code"), timedOut);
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


test("the published fields tell the review which document paths are accepted", () => {
  const sentence =
    "`path` is relative to the repository root, written as `git ls-files` prints it, and must be a regular file of this repository in this worktree. A directory, a symlink, a file reached through a symlinked directory, a file git ignores, and a file outside this repository are rejected. List each path once. Name a rejected file you consulted in `assessments.documentation` instead.";
  assert.ok(independent.prompt.includes(sentence));
  assert.ok(!independent.prompt.includes("must be a regular file in this worktree"));
});

test("the repair prompt and the earlier-findings paragraph explain basis, quote, proof and scope", () => {
  for (const prompt of [repairPrompt(ISSUE, BASE, "{}"), followup]) {
    for (const word of ["`basis`", "`quote`", "`proof`", "`quoted`", "`proven`", "`in-scope`", "`in_scope`", "`out_of_scope`", "innermost function", "you do not have to fix them"]) assert.ok(prompt.includes(word), `${word} in ${prompt}`);
  }
});

test("the repair prompt says an in-scope finding is judged by the scope found again, whatever remains out of scope", () => {
  const prompt = repairPrompt(ISSUE, BASE, "{}");
  for (const phrase of ["For a finding whose `basis` is `in-scope`, launch.ts finds again the lines the change added or changed", "Matches outside them (`out_of_scope`) do not change the judgment"]) {
    assert.ok(prompt.includes(phrase), phrase);
  }
});

test("both reviewers separate evidence and prioritize repairs while allowing new examples", () => {
  for (const { prompt } of [self, independent]) {
    for (const text of ["Both reviewers assess every candidate independently", "both versions", "occurrence", "expected", "observed", "impact", "prioritize the previous fixes", "new counterexamples", "matches syntax only", "do not alone establish a violation"]) assert.ok(prompt.includes(text), text);
    assert.match(prompt, /scope-unrunnable.*in-scope.*fails-on-both/s);
  }
});

test("the self-review prompt carries the Issue between the markers", () => {
  assert.ok(self.prompt.includes(`\nISSUE_TEXT_BEGIN\n${TEXT.title}\n\n${TEXT.body}\nISSUE_TEXT_END`));
});

test("the review prompt asks for quote and proof instead of required, names the citable headings, and names each treatment", () => {
  const prompt = self.prompt;
  assert.ok(!prompt.includes("`required`"), prompt);
  const words = ["`quote`", "`proof`", "`範囲`", "`完了条件`", "`不変条件`", "`状態と遷移`", "`範囲外`", "`bun test ./<path>`", "`ast-grep scan --rule`"];
  for (const word of words) assert.ok(prompt.includes(word), word);
  assert.ok(!prompt.includes("$TMPDIR"), prompt);
  assert.ok(prompt.includes("launch.ts runs every proof itself."), prompt);
  assert.ok(!prompt.includes("temporary copy"), prompt);
  for (const treatment of ["unproven", "not-shown", "current-unrunnable", "proven", "scope-unrunnable", "in-scope", "fails-on-both", "out-of-scope", "base-unrunnable"]) assert.ok(prompt.includes(`\`${treatment}\``), treatment);
});

test("the review prompt gives the --timeout of a test proof and says a proof past that limit is unrunnable for timeout", () => {
  const prompt = self.prompt;
  assert.match(prompt, /`bun test \.\/<path>` with `--timeout=\d+`/);
  assert.match(prompt, /unrunnable.*`timeout`/);
});

test("public explanations keep required results and verification limits separate from private findings", () => {
  assert.match(independent.prompt, /required findings/);
  assert.match(independent.prompt, /optional findings or out-of-scope matches/);
  assert.match(independent.prompt, /limits of that verification/);
  assert.doesNotMatch(independent.prompt, /of each finding/);
});

test("the repair prompt says launch.ts runs a test or ast-grep proof again, asks to keep the test proof at its path, and explains a launch reopening", () => {
  const prompt = repairPrompt(ISSUE, BASE, "{}");
  for (const word of ["runs the recorded `proof` again", "at the same `path`", "Do not keep the rule of an `ast-grep` proof", "`side` is `launch`"]) {
    assert.ok(prompt.includes(word), `${word} in ${prompt}`);
  }
});

const resumingPrompts: [string, string][] = [
  ["repair", repairPrompt(ISSUE, BASE, "{}")],
  ["check", checkFailedPrompt({ issue: ISSUE, repository: "o/r", base: BASE, command: "bun run check:feedback", exitCode: 1, logTail: "" })],
  ["continue", continuePrompt(ISSUE, "o/r", BASE, NOT_DONE)],
  ["capture", captureFailedPrompt({ issue: ISSUE, repository: "o/r", base: BASE, how: "with exit code 1", logTail: "" })],
  ["reread", rereadPrompt(ISSUE, "o/r", TEXT, BASE)],
];

for (const [name, prompt] of resumingPrompts) {
  test(`the ${name} prompt forbids the changes that silence a proof and says launch.ts stops the run on them`, () => {
    for (const word of ["`ast-grep-ignore`", "`preload`", "`sgconfig.yml`", "`.gitattributes`", "`.ignore`", "`.skipIf`", "`.todoIf`", "stops the run"]) {
      assert.ok(prompt.includes(word), `${word} in ${prompt}`);
    }
  });
}

test("the explanation of basis separates a proven test proof from a proven ast-grep proof", () => {
  const paragraph = followup;
  assert.ok(paragraph.includes("whose `test` proof fails on the current tree and passes on the base commit"), paragraph);
  assert.ok(paragraph.includes("whose `ast-grep` proof has on the current tree a match that the base commit does not have"), paragraph);
});

test("both reviewers revisit pending inputs without inheriting a conclusion or a previous judgment task", () => {
  const pending = [{ key: "1-self-2", condition: "end precedes start", location: "ranges.ts:5", action: "reverse everything", question: "private question" }];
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
    assert.match(prompt, /only when prior_duplicate exists or prior_candidates is nonempty/);
    assert.match(prompt, /Never set both duplicate and separation/);
    assert.match(prompt, /new cases without prior links, set separation to ""/);
  }
});

test("reconsideration references only unchanged reports in their original slots", () => {
  const original = ["a", "b", "c"].map(key => ({ key, check: { output: key }, evidence: ["source"] }));
  const cases = original.map((item, i) => ({
    ...structuredClone(item), measurement: ["coverage"], token: "token-" + item.key,
    check: i === 1 ? { output: "corrected" } : item.check,
  }));
  for (const side of ["self", "independent"]) {
    const render = (phase: string, reports = cases) => {
      const prompt = evaluationPrompt(side, { phase, original, cases: reports });
      return JSON.parse(prompt.split("\nEVALUATION_INPUT\n")[1]);
    };
    const input = render("reconsider");
    assert.deepEqual(input.cases, cases);
    assert.deepEqual(input.original, [{ case_index: 0, key: "a" }, original[1], { case_index: 2, key: "c" }]);
    assert.deepEqual(render("verification").original, original);
    assert.deepEqual(render("reconsider", [cases[2], cases[1], cases[0]]).original, original);
    assert.deepEqual(render("reconsider", cases.map(item => ({ ...item, evidence: ["changed"] }))).original, original);
  }
});
