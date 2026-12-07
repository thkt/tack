/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import {
  captureFailedPrompt,
  checkFailedPrompt,
  commitMessageOf,
  continuePrompt,
  earlierParagraph,
  independentOpening,
  promptFor,
  PUBLISHED_FIELDS,
  repairPrompt,
  rereadPrompt,
  resumePrompt,
  reviewPrompt,
  selfOpening,
} from "../scripts/prompts.ts";

const ISSUE = 7;
const BASE = "b".repeat(40);
const NOT_DONE = "HEAD of the worktree /w is 1234567, which is neither the commit to stack the change on nor a single commit on top of it.";
const SCRATCH = "/tmp/claude/claude-501/launch-review-Ab12Cd";
const TEXT = { title: "[Feature] Add it's flag", body: "Body." };
const LOCATION = { spec: "apps/web/e2e/capture.spec.ts", config: "apps/web/playwright.config.ts" };
const CAPTURE_TOKENS = ["capture.spec", "CAPTURE_OUTPUT", "capture-media"];

const changingPrompts: [string, string][] = [
  ["implement", promptFor(ISSUE, "o/r", TEXT, false)],
  ["implement with Playwright", promptFor(ISSUE, "o/r", TEXT, true)],
  ["resume", resumePrompt(ISSUE, "o/r", TEXT, BASE)],
  ["repair", repairPrompt(ISSUE, BASE, "{}")],
  ["reread", rereadPrompt(ISSUE, "o/r", TEXT, BASE)],
  ["continue", continuePrompt(ISSUE, "o/r", BASE, NOT_DONE)],
  ["capture", captureFailedPrompt({ issue: ISSUE, repository: "o/r", base: BASE, how: "with exit code 1", logTail: "", location: LOCATION })],
  ["check", checkFailedPrompt({ issue: ISSUE, repository: "o/r", base: BASE, command: "npm run check:feedback", exitCode: 1, logTail: "" })],
];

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

test("the self-review and independent-review prompts forbid the commit and carry no commit command", () => {
  for (const opening of [selfOpening(ISSUE, TEXT, BASE), independentOpening(ISSUE, "o/r", TEXT, BASE)]) {
    const prompt = reviewPrompt(opening, [], [], [], SCRATCH);
    assert.ok(prompt.includes("Do not commit."), prompt);
    assert.ok(!prompt.includes("git commit"), prompt);
  }
});

test("the implement prompt has a capture step that names capture.spec, CAPTURE_OUTPUT, and capture-media only when the worktree has a Playwright config file", () => {
  const withPlaywright = promptFor(ISSUE, "o/r", TEXT, true);
  for (const token of CAPTURE_TOKENS) assert.ok(withPlaywright.includes(token), token);
  const steps = withPlaywright.split("\n").filter((line) => /^\d+\. /.test(line));
  assert.equal(steps.length, 3);
  assert.ok(steps[2].startsWith("3. ") && steps[2].includes("capture.spec"), steps[2]);
  const without = promptFor(ISSUE, "o/r", TEXT, false);
  for (const token of CAPTURE_TOKENS) assert.ok(!without.includes(token), token);
});

test("the capture prompt names the spec and config paths when launch.ts found them, says when it did not, and never names .dotagents.json", () => {
  const input = { issue: ISSUE, repository: "o/r", base: BASE, how: "with exit code 1", logTail: "tail" };
  const found = captureFailedPrompt({ ...input, location: LOCATION });
  assert.ok(found.includes(`\`${LOCATION.spec}\``), found);
  assert.ok(found.includes(`\`${LOCATION.config}\``), found);
  assert.ok(found.includes("outside the sandbox"), found);
  assert.ok(!found.includes(".dotagents.json"), found);
  const missing = captureFailedPrompt({ ...input, location: null });
  assert.ok(missing.includes("could not find exactly one capture spec"), missing);
  assert.ok(!missing.includes(LOCATION.spec), missing);
  assert.ok(!missing.includes(".dotagents.json"), missing);
});

test("the published fields tell the review which document paths are accepted", () => {
  const sentence =
    "`path` is relative to the repository root, written as `git ls-files` prints it, and must be a regular file of this repository in this worktree. A directory, a symlink, a file reached through a symlinked directory, a file git ignores, and a file outside this repository are rejected. List each path once. Name a rejected file you consulted in `assessments.documentation` instead.";
  assert.ok(PUBLISHED_FIELDS.includes(sentence));
  assert.ok(!PUBLISHED_FIELDS.includes("must be a regular file in this worktree"));
});

test("the repair prompt and the earlier-findings paragraph explain basis, quote, and proof", () => {
  for (const prompt of [repairPrompt(ISSUE, BASE, "{}"), earlierParagraph("{}")]) {
    for (const word of ["`basis`", "`quote`", "`proof`", "`quoted`", "`proven`"]) assert.ok(prompt.includes(word), `${word} in ${prompt}`);
  }
});

test("the repair prompt and the earlier-findings paragraph explain the in-scope basis, its in_scope matches, and that out_of_scope matches need not be fixed", () => {
  for (const prompt of [repairPrompt(ISSUE, BASE, "{}"), earlierParagraph("{}")]) {
    for (const word of ["`in-scope`", "`in_scope`", "`out_of_scope`", "innermost function", "you do not have to fix them"]) assert.ok(prompt.includes(word), `${word} in ${prompt}`);
  }
});

test("the repair prompt says an in-scope finding is judged by the scope found again, whatever remains out of scope", () => {
  const prompt = repairPrompt(ISSUE, BASE, "{}");
  for (const phrase of ["For a finding whose `basis` is `in-scope`, launch.ts finds again the lines the change added or changed", "Matches outside them (`out_of_scope`) do not change the judgment"]) {
    assert.ok(prompt.includes(phrase), phrase);
  }
});

test("the review prompt puts the in-scope row after the proven ast-grep row and before the preexisting row", () => {
  const prompt = reviewPrompt(selfOpening(ISSUE, TEXT, BASE), [], [], [], SCRATCH);
  const at = (word: string) => prompt.indexOf(word);
  assert.ok(at("6. An `ast-grep` proof matches") < at("7. An `ast-grep` proof also matches on the base commit"), prompt);
  assert.ok(at("(`in-scope`)") < at("9. The proof also fails on the base commit: not required (`preexisting`)"), prompt);
});

test("the review prompt puts the scope-unrunnable row after the proven ast-grep row and before the in-scope row", () => {
  const prompt = reviewPrompt(selfOpening(ISSUE, TEXT, BASE), [], [], [], SCRATCH);
  const at = (word: string) => prompt.indexOf(word);
  assert.ok(at("6. An `ast-grep` proof matches") < at("(`scope-unrunnable`)"), prompt);
  assert.ok(at("(`scope-unrunnable`)") < at("(`in-scope`)"), prompt);
});

test("the self-review prompt carries the Issue between the markers", () => {
  assert.ok(selfOpening(ISSUE, TEXT, BASE).includes(`\nISSUE_TEXT_BEGIN\n${TEXT.title}\n\n${TEXT.body}\nISSUE_TEXT_END`));
});

test("the review prompt asks for quote and proof instead of required, names the citable headings, and names each treatment", () => {
  const prompt = reviewPrompt(selfOpening(ISSUE, TEXT, BASE), [], [], [], SCRATCH);
  assert.ok(!prompt.includes("`required`"), prompt);
  const words = ["`quote`", "`proof`", "`範囲`", "`完了条件`", "`不変条件`", "`状態と遷移`", "`範囲外`", "`bun test ./<path>`", "`ast-grep scan --rule`"];
  for (const word of words) assert.ok(prompt.includes(word), word);
  for (const treatment of ["unproven", "not-shown", "current-unrunnable", "proven", "scope-unrunnable", "in-scope", "preexisting", "base-unrunnable"]) assert.ok(prompt.includes(`\`${treatment}\``), treatment);
});

test("the review prompt names the scratch directory it is given for scratch files and for the proof copy, and does not name $TMPDIR", () => {
  const prompt = reviewPrompt(selfOpening(ISSUE, TEXT, BASE), [], [], [], SCRATCH);
  assert.ok(prompt.includes(`Scratch files go under ${SCRATCH},`), prompt);
  assert.ok(prompt.includes(`confirm in a copy under ${SCRATCH},`), prompt);
  assert.ok(!prompt.includes("$TMPDIR"), prompt);
});

test("the review prompt gives the --timeout of a test proof and says a proof past that limit is unrunnable for timeout", () => {
  const prompt = reviewPrompt(selfOpening(ISSUE, TEXT, BASE), [], [], [], SCRATCH);
  assert.match(prompt, /`bun test \.\/<path>` with `--timeout=\d+`/);
  assert.match(prompt, /unrunnable.*`timeout`/);
});

test("the published fields ask for the condition, problem, and action of each finding, not only of the findings that are not required", () => {
  assert.ok(PUBLISHED_FIELDS.includes("and `condition`, `problem`, and `action` of each finding."), PUBLISHED_FIELDS);
  assert.ok(!PUBLISHED_FIELDS.includes("not required"), PUBLISHED_FIELDS);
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
  ["capture", captureFailedPrompt({ issue: ISSUE, repository: "o/r", base: BASE, how: "with exit code 1", logTail: "", location: LOCATION })],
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
  const paragraph = earlierParagraph("{}");
  assert.ok(paragraph.includes("whose `test` proof fails on the current tree and passes on the base commit"), paragraph);
  assert.ok(paragraph.includes("whose `ast-grep` proof has on the current tree a match that the base commit does not have"), paragraph);
});
