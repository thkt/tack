/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { CLEAN, commitFile, fakeClaude, fakePublishGh, fakeReviewer, fixture, git, outputOf, prepare, publish, removeCreatedRootsAfterAll, review, rewriteLaunch, run, SESSION_REPLY, sha256, worktreeOf } from "./_launch-fixture.ts";

removeCreatedRootsAfterAll();

const RULE = "id: console\nlanguage: TypeScript\nrule:\n  pattern: console.log(3)\n";

test("publish stays ok when launch.json holds a pending fingerprint whose time cannot be read", () => {
  const f = fixture();
  commitFile(f.repo, "package.json", `${JSON.stringify({ name: "fixture", packageManager: "bun@1.4.5" })}\n`);
  commitFile(f.repo, "a.ts", "console.log(1);\nconsole.log(1);\n");
  git(f.repo, "push", "-q", "origin", "main");
  assert.equal(prepare(f).status, 0);
  fakeClaude(f, `printf 'console.log(1);\\n' > a.ts\n${SESSION_REPLY}`);
  assert.equal(run(f, ["implement", "--worktree", worktreeOf(f)]).status, 0);
  fakeReviewer(f, CLEAN);
  assert.equal(outputOf(review(f)).verdict, "accepted");
  const proof = { kind: "ast-grep", path: "", content: "", rule: RULE };
  const fingerprint = sha256(JSON.stringify(["ast-grep", RULE])).slice(0, 40);
  const finding = { quote: "", location: "a.ts:1", condition: "c", problem: "p", action: "a", proof };
  const failing = { verdict: "fails", output: "", matches: [] };
  rewriteLaunch(f, (stored) => {
    const reviews = [...(stored.reviews as Record<string, unknown>[])];
    const last = reviews[reviews.length - 1];
    const independent = { ...(last.independent as Record<string, unknown>), findings: [finding], treatments: [{ treatment: "preexisting", quote_valid: false, current: failing, base: failing }] };
    reviews[reviews.length - 1] = { ...last, independent };
    return { ...stored, reviews, filed: [{ fingerprint, state: "pending", at: "interrupted" }] };
  });
  fakePublishGh(f);
  const result = publish(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.equal(outputOf(result).ok, true);
});
