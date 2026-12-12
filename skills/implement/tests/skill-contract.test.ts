import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const sides = [
  { name: "ja", dir: join(root, "skills", "implement"), declines: /自分では打たない/ },
].map((side) => ({ ...side, skill: readFileSync(join(side.dir, "SKILL.md"), "utf8") }));

const REVIEWS_FILTER = "{base, reviews, filed}";
const REPLY_FILTER = ".implement.reply";
const ONTO_FILTER = ".publications[-1].commit // .base";
const LAST_REPLY_FILTER = '[.implement, .repairs[]?, .rereads[]?, .continues[]?] | map(select((.reply // "") != "")) | max_by(.at) | .reply // empty';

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

test("every launch.ts action the skill calls is one the launch.ts usage lists, and the skill calls exactly prepare, run, body, publish, and agree", () => {
  const result = spawnSync(process.execPath, ["skills/implement/scripts/launch.ts"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 2);
  const usage = result.stderr;
  assert.match(usage, /^ +launch\.ts publish --worktree <abs path> --body-digest <sha256>$/m);
  for (const { name, skill } of sides) {
    const actions = new Set([...skill.matchAll(/`launch\.ts ([a-z]+) --/g)].map((match) => match[1]));
    assert.deepEqual([...actions].sort(), ["agree", "body", "prepare", "publish", "run"], `${name}: the actions SKILL.md calls`);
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

test("Phase 3 of the skill reads the reviews and the reply of the launch record with the two jq commands", () => {
  for (const { name, skill } of sides) {
    const phase3 = section(skill, "## Phase 3");
    for (const command of [`jq '${REVIEWS_FILTER}' "<launch_file>"`, `jq -r '${REPLY_FILTER}' "<launch_file>"`])
      assert.ok(phase3.includes(command), `${name}: Phase 3 does not carry ${command}`);
  }
});

test("the two jq filters of Phase 3 return all reviews and legacy filing history, and the reply string of the implement session", () => {
  const review = (label: string) => ({ findings: [{ id: `${label}-1` }], verified: label.startsWith("last") });
  const record = {
    base: "original",
    filed: [{ state: "pending" }],
    implement: { reply: "decided to keep the old name" },
    reviews: [
      { self: { ...review("first-self"), extra: 1 }, independent: review("first-independent") },
      { self: { ...review("last-self"), extra: 1 }, independent: review("last-independent") },
    ],
  };
  const dir = mkdtempSync(join(tmpdir(), "skill-contract-jq-"));
  try {
    const file = join(dir, "launch.json");
    writeFileSync(file, JSON.stringify(record));
    const reviews = execFileSync("jq", ["-c", REVIEWS_FILTER, file], { encoding: "utf8" }).trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(reviews, [{ base: record.base, reviews: record.reviews, filed: record.filed }]);
    assert.equal(execFileSync("jq", ["-r", REPLY_FILTER, file], { encoding: "utf8" }), "decided to keep the old name\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 2 reads the last reply of the implementing session with the jq command when the result file is empty", () => {
  for (const { name, skill } of sides) {
    const command = `jq -r '${LAST_REPLY_FILTER}' "$(git -C "<worktree>" rev-parse --path-format=absolute --git-path agent-gate/launch.json)"`;
    assert.ok(section(skill, "## Phase 2").includes(command), `${name}: Phase 2 does not carry ${command}`);
  }
});

test("the jq filter of Phase 2 returns the latest non-empty reply across the records, and prints nothing for an empty record", () => {
  const record = {
    implement: { reply: "a", at: "2026-01-01T00:00:00.000Z" },
    repairs: [
      { reply: "b", at: "2026-01-01T00:01:00.000Z" },
      { reply: "", at: "2026-01-01T00:05:00.000Z" },
    ],
    continues: [{ reply: "c", at: "2026-01-01T00:03:00.000Z" }],
  };
  const dir = mkdtempSync(join(tmpdir(), "skill-contract-jq-"));
  try {
    const file = join(dir, "launch.json");
    writeFileSync(file, JSON.stringify(record));
    assert.equal(execFileSync("jq", ["-r", LAST_REPLY_FILTER, file], { encoding: "utf8" }), "c\n");
    const empty = join(dir, "empty.json");
    writeFileSync(empty, "{}");
    assert.equal(execFileSync("jq", ["-r", LAST_REPLY_FILTER, empty], { encoding: "utf8" }), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 3 commits the leftover changes with commit -m when HEAD is the commit the jq filter names, and with commit --amend --no-edit otherwise", () => {
  for (const { name, skill } of sides) {
    const phase3 = section(skill, "## Phase 3");
    for (const command of [
      'git -C "<worktree>" status --porcelain',
      'git -C "<worktree>" rev-parse HEAD',
      `jq -r '${ONTO_FILTER}' "<launch_file>"`,
      'git -C "<worktree>" commit -m',
      'git -C "<worktree>" commit --amend --no-edit',
    ])
      assert.ok(phase3.includes(command), `${name}: Phase 3 does not carry ${command}`);
  }
});

const ontoOf = (record: Record<string, unknown>): string => {
  const dir = mkdtempSync(join(tmpdir(), "skill-contract-onto-"));
  try {
    const file = join(dir, "launch.json");
    writeFileSync(file, JSON.stringify(record));
    return execFileSync("jq", ["-r", ONTO_FILTER, file], { encoding: "utf8" }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("the commit filter of Phase 3 names the base before any publication and the last published commit after one", () => {
  assert.equal(ontoOf({ base: "b1" }), "b1");
  assert.equal(ontoOf({ base: "b1", publications: [{ commit: "p1" }, { commit: "p2" }] }), "p2");
});

test("following Phase 3 after the session committed and the capture added media leaves one commit on top of the base that holds the media", () => {
  const dir = mkdtempSync(join(tmpdir(), "skill-contract-commit-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    writeFileSync(join(dir, "a.txt"), "a");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "a.txt"), "changed");
    git("add", "-A");
    git("commit", "-q", "-m", "session");
    writeFileSync(join(dir, "shot.png"), "media");
    assert.notEqual(git("status", "--porcelain"), "");
    git("add", "-A");
    if (git("rev-parse", "HEAD") === ontoOf({ base })) git("commit", "-q", "-m", "title (#1)");
    else git("commit", "-q", "--amend", "--no-edit");
    assert.equal(git("rev-parse", "HEAD^"), base);
    assert.equal(git("show", "HEAD:shot.png"), "media");
    assert.equal(git("status", "--porcelain"), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("review the entire body after commit and keep unresolved findings local through comment and scoping", () => {
  for (const { dir, skill } of sides) {
    const phase = section(skill, "## Phase 3");
    const commands = ["commit --amend", "launch.ts body --worktree", "body_file", 'launch.ts publish --worktree "<worktree>" --body-digest "<body_digest>"'];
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
