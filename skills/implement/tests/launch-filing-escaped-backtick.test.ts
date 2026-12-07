/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { CLEAN, commitFile, fakeClaude, fakePublishGh, fakeReviewer, fixture, ghCallsOf, git, outputOf, prepare, publish, review, rewriteLaunch, run, SESSION_REPLY, worktreeOf, removeCreatedRootsAfterAll } from "./_launch-fixture.ts";

removeCreatedRootsAfterAll();

const textOutsideCodeSpans = (text: string): string => {
  let plain = "";
  let at = 0;
  while (at < text.length) {
    if (text[at] === "\\" && at + 1 < text.length) {
      plain += text[at + 1] === "`" ? "" : text[at + 1];
      at += 2;
      continue;
    }
    if (text[at] !== "`") {
      plain += text[at];
      at += 1;
      continue;
    }
    let end = at;
    while (text[end] === "`") end += 1;
    let close = -1;
    for (let next = text.indexOf("`", end); next !== -1; ) {
      let stop = next;
      while (text[stop] === "`") stop += 1;
      if (stop - next === end - at) {
        close = stop;
        break;
      }
      next = text.indexOf("`", stop);
    }
    if (close === -1) {
      at = end;
      continue;
    }
    plain += " ";
    at = close;
  }
  return plain;
};

test("a mention after a backslash-escaped backtick in the condition is inside a code span when the Issue body is rendered", () => {
  const f = fixture();
  commitFile(f.repo, "a.ts", "console.log(1);\nconsole.log(1);\n");
  git(f.repo, "push", "-q", "origin", "main");
  assert.equal(prepare(f).status, 0);
  fakeClaude(f, `printf 'console.log(1);\\n' > a.ts\n${SESSION_REPLY}`);
  assert.equal(run(f, ["implement", "--worktree", worktreeOf(f)]).status, 0);
  fakeReviewer(f, CLEAN);
  assert.equal(outputOf(review(f)).verdict, "accepted");
  const proof = { kind: "ast-grep", path: "", content: "", rule: "id: console\nlanguage: TypeScript\nrule:\n  pattern: console.log(3)\n" };
  const condition = "Writing \\`@someone` in a reply pings #7 on load.";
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
  const line = String(created.body).split("\n").find((entry) => entry.startsWith("- Condition: ")) ?? "";
  assert.ok(line.includes("someone"), line);
  assert.doesNotMatch(textOutsideCodeSpans(line), /@[A-Za-z0-9-]+|#\d+/, line);
});
