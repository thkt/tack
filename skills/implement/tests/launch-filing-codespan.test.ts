/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { CLEAN, commitFile, fakeClaude, fakePublishGh, fakeReviewer, fixture, ghCallsOf, git, outputOf, prepare, publish, review, rewriteLaunch, run, SESSION_REPLY, worktreeOf, removeCreatedRootsAfterAll } from "./_launch-fixture.ts";

removeCreatedRootsAfterAll();

test("a mention and an Issue number already inside a code span of the condition stay inside that code span in the Issue body", () => {
  const f = fixture();
  commitFile(f.repo, "a.ts", "console.log(1);\nconsole.log(1);\n");
  git(f.repo, "push", "-q", "origin", "main");
  assert.equal(prepare(f).status, 0);
  fakeClaude(f, `printf 'console.log(1);\\n' > a.ts\n${SESSION_REPLY}`);
  assert.equal(run(f, ["implement", "--worktree", worktreeOf(f)]).status, 0);
  fakeReviewer(f, CLEAN);
  assert.equal(outputOf(review(f)).verdict, "accepted");
  const proof = { kind: "ast-grep", path: "", content: "", rule: "id: console\nlanguage: TypeScript\nrule:\n  pattern: console.log(3)\n" };
  const condition = "Running `npm i @types/node` after `gh issue view #12` logs on load.";
  const finding = { quote: "", location: "a.ts:1", condition, problem: "p", action: "a", proof };
  const treated = { treatment: "preexisting", quote_valid: false, current: { verdict: "fails", output: "", matches: [{ file: "z.ts", text: "console.log(3)", line: 7, end_line: 7 }] }, base: null };
  rewriteLaunch(f, (stored) => {
    const reviews = [...(stored.reviews as Record<string, unknown>[])];
    const last = reviews[reviews.length - 1];
    reviews[reviews.length - 1] = { ...last, independent: { ...(last.independent as Record<string, unknown>), findings: [finding], treatments: [treated] } };
    return { ...stored, reviews };
  });
  fakePublishGh(f, {});
  const result = publish(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const [created] = ghCallsOf(f, "issue-create");
  assert.ok(String(created.body).includes(`- Condition: ${condition}`), String(created.body));
});
