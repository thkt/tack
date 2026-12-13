import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const sides = [
  { name: "ja", dir: join(root, "skills", "implement"), declines: /自分では打たない/ },
].map((side) => ({ ...side, skill: readFileSync(join(side.dir, "SKILL.md"), "utf8") }));

const section = (doc: string, heading: string): string => {
  const start = doc.indexOf(`\n${heading}`);
  assert.ok(start >= 0, `the document lost ${heading}`);
  const end = doc.indexOf("\n## ", start + 1);
  return end < 0 ? doc.slice(start) : doc.slice(start, end);
};

const frontmatterEnd = (doc: string): number => {
  assert.ok(doc.startsWith("---\n"), "SKILL.md opens with frontmatter");
  return doc.indexOf("\n---\n", 4) + "\n---\n".length;
};

const occurrences = (text: string, phrase: string): number => text.split(phrase).length - 1;

const sentences = (text: string): string[] =>
  text.split(/(?<=。)|(?<=\.)\s+|\n/).map((sentence) => sentence.trim().replace(/[。.]$/, ""));

test("every launch.ts action the skill calls is one the launch.ts usage lists, and preparation uses the inspected base", () => {
  const result = spawnSync(process.execPath, ["skills/implement/scripts/launch.ts"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 2);
  const usage = result.stderr;
  assert.match(usage, /^ +launch\.ts publish --worktree <abs path> --body-digest <sha256>$/m);
  for (const { name, skill } of sides) {
    const actions = new Set([...skill.matchAll(/`launch\.ts ([a-z]+) --/g)].map((match) => match[1]));
    assert.deepEqual([...actions].sort(), ["agree", "body", "inspect", "preflight", "prepare", "publish", "run"], `${name}: the actions SKILL.md calls`);
    assert.ok(skill.includes('launch.ts prepare --repo "<repo>" --issue <番号> --base <base>'));
    for (const action of actions) assert.ok(usage.includes(`launch.ts ${action} `), `${name}: the usage does not list ${action}`);
  }
});

test("the skill points at launch.ts by its path from the skill directory, and that file exists", () => {
  for (const { name, skill } of sides) assert.ok(skill.includes("`scripts/launch.ts`"), `${name}: SKILL.md does not name the launch.ts path`);
  assert.ok(existsSync(join(root, "skills", "implement", "scripts", "launch.ts")));
});

test("every reference the skill names exists", () => {
  for (const { name, dir, skill } of sides) {
    for (const reference of ["launch-stops.md", "publish.md", "capture.md"]) {
      assert.ok(skill.includes(`](references/${reference})`), `${name}: SKILL.md does not name ${reference}`);
      assert.ok(existsSync(join(dir, "references", reference)), `${name}: ${reference} does not exist`);
    }
  }
});

test("the skill leaves the push and the PR creation to launch.ts publish, naming each only in the sentence that declines to run it", () => {
  for (const { name, skill, declines } of sides) {
    assert.ok(section(skill, "## Phase 3").includes("launch.ts publish --worktree"), `${name}: Phase 3 does not call publish`);
    for (const command of ["gh pr create", "git push"]) {
      assert.equal(occurrences(skill, command), 1, `${name}: SKILL.md names ${command} more than once or not at all`);
      const sentence = sentences(skill).find((candidate) => candidate.includes(command));
      assert.match(sentence ?? "", declines, `${name}: the sentence naming ${command} does not decline to run it`);
    }
  }
});

test("Phase 3 of the skill handles --no-publish", () => {
  for (const { name, skill } of sides) assert.ok(section(skill, "## Phase 3").includes("--no-publish"), `${name}: Phase 3 does not handle --no-publish`);
});

test("the skill tells the session to call launch.ts with the sandbox off", () => {
  for (const { name, skill } of sides) assert.ok(skill.includes("sandbox の外で呼ぶ"), `${name}: SKILL.md does not turn the sandbox off`);
});

test("the publish reference comments before calling launch.ts ready", () => {
  for (const { name, dir } of sides) {
    const publish = readFileSync(join(dir, "references", "publish.md"), "utf8");
    for (const command of ["gh pr edit", "gh pr checks", "gh pr ready"]) {
      assert.ok(!publish.includes(command), `${name}: publish.md calls ${command}`);
    }
    const usage = spawnSync(process.execPath, [join(dir, "scripts", "launch.ts")], { encoding: "utf8" });
    assert.match(usage.stderr, /^ +launch\.ts ready --worktree <abs path>$/m);
    const positions = ["gh pr comment", "launch.ts ready --worktree"].map((command) => publish.indexOf(command));
    assert.ok(positions.every((position) => position >= 0), `${name}: publish.md lost a command: ${positions}`);
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, `${name}: publish.md runs the commands out of order`);
  }
});

test("the skill body and its three references stay within 100 lines", () => {
  for (const { name, dir, skill } of sides) {
    for (const [file, text] of [
      ["SKILL.md", skill.slice(frontmatterEnd(skill))],
      ...["publish.md", "capture.md", "launch-stops.md"].map((reference) => [reference, readFileSync(join(dir, "references", reference), "utf8")]),
    ]) {
      const lines = text.trimEnd().split("\n").length;
      assert.ok(lines <= 100, `${name}: ${file} is ${lines} lines`);
    }
  }
});

test("the skill uses inspect for recovery and reporting and leaves commits to launch", () => {
  for (const { skill } of sides) {
    for (const phase of ["## Phase 2", "## Phase 3"]) {
      assert.ok(section(skill, phase).includes('launch.ts inspect --worktree "<worktree>"'));
    }
    assert.doesNotMatch(skill, /`jq |git [^`]*\b(?:add|commit)\b/);
  }
});

test("review the entire body after commit and keep unresolved findings local through comment and scoping", () => {
  for (const { dir, skill } of sides) {
    const phase = section(skill, "## Phase 3");
    const commands = ["launch.ts inspect --worktree", "launch.ts body --worktree", "body_file", 'launch.ts publish --worktree "<worktree>" --body-digest "<body_digest>"'];
    const positions = commands.map((command) => phase.indexOf(command));
    assert.ok(positions.every((at, i) => at >= 0 && (!i || at > positions[i - 1])));
    for (const term of ["全巡", "out_of_scope", "preexisting", "再現", "採用を待たず", "公開せず", "pending"]) assert.ok(skill.includes(term), term);
    const comment = readFileSync(join(dir, "references", "publish.md"), "utf8");
    assert.match(comment, /投稿前に全文[^。]*読む/);
    assert.match(comment, /未採用.*範囲外.*起票結果.*載せない/);
    assert.doesNotMatch(comment, /`filed`|自己レビューの必須でない指摘/);
    const scoping = readFileSync(join(dir, "..", "scoping", "SKILL.md"), "utf8");
    for (const term of ["選んだ指摘だけ", "重複", "pending", "新規起票しない", "公開先", "採用だけでは投稿しない"]) assert.ok(scoping.includes(term), term);
  }
});
