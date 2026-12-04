/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");

const PUBLISH_REF = "[publish.md](../_lib/publish.md)";

const ACCEPTED_PREFIXES = ["bug", "chore", "docs", "feature"];

const PUBLISHERS = [
  { skill: "sweep", branch: "refactor/sweep-<", prefix: "Chore" },
  { skill: "dr", branch: "docs/dr-<", prefix: "Docs" },
  { skill: "outcome", branch: "`docs/outcome`", prefix: "Docs" },
];

const numberedSteps = (doc: string) =>
  [...doc.matchAll(/^(\d+)\. (.*)$/gm)].map((m) => ({ n: Number(m[1]), text: m[2] }));

const stepNaming = (doc: string, needle: string) => {
  const step = numberedSteps(doc).find((s) => s.text.includes(needle));
  assert.ok(step, `a step names ${needle}`);
  return step;
};

const body = (doc: string) => {
  assert.ok(doc.startsWith("---\n"), "the file opens with frontmatter");
  const end = doc.indexOf("\n---\n", 4);
  assert.ok(end > 0, "the frontmatter closes");
  return doc.slice(end + "\n---\n".length);
};

const PUBLISH_DOC = "skills/_lib/publish.md";

test("publish.md commits before it pushes, skips the push when a hook stops the commit, and never stages everything", () => {
  const doc = read(PUBLISH_DOC);
  assert.match(doc, /gh pr create --draft /, "the PR is a draft");
  const commit = stepNaming(doc, "git commit -F");
  const push = stepNaming(doc, "git push");
  assert.ok(commit.n < push.n, "the commit step comes before the push step");
  assert.match(commit.text, /hook/, "the commit step names the hook");
  assert.match(commit.text, /push をせず/, "a hook that stops the commit stops the push");
  const addAll = stepNaming(doc, "git add -A");
  assert.match(addAll.text, /使わない/, "git add -A is named only to forbid it");
});

test("publish.md looks for a same-named branch both locally and on the remote", () => {
  const step = stepNaming(read(PUBLISH_DOC), "git switch -c");
  assert.match(step.text, /git branch --list /, "the local lookup");
  assert.match(step.text, /git ls-remote --heads /, "the remote lookup");
  assert.match(step.text, /`-2`/, "the numeric suffix");
});

test("each publishing skill points at publish.md and passes its branch and an Issue title prefix", () => {
  for (const { skill, branch, prefix } of PUBLISHERS) {
    const rel = `skills/${skill}/SKILL.md`;
    const doc = read(rel);
    assert.ok(doc.includes(PUBLISH_REF), `${rel}: names ${PUBLISH_REF}`);
    assert.ok(
      existsSync(join(REPO_ROOT, dirname(rel), "..", "_lib", "publish.md")),
      `${rel}: the reference resolves to a file`,
    );
    const branchRow = doc.split("\n").find((line) => /^\| branch +\|/.test(line));
    assert.ok(branchRow?.includes(branch), `${rel}: the branch row passes ${branch}`);
    const subjectRow = doc.split("\n").find((line) => /^\| 件名 +\|/.test(line));
    const passed = /`\[(\w+)\] /.exec(subjectRow ?? "")?.[1];
    assert.equal(passed, prefix, `${rel}: the subject row opens with [${prefix}]`);
    assert.ok(
      ACCEPTED_PREFIXES.includes(passed.toLowerCase()),
      `${rel}: [${passed}] is an accepted prefix (${ACCEPTED_PREFIXES.join(", ")})`,
    );
  }
});

test("the publishing skills keep their SKILL.md body within 100 lines", () => {
  for (const { skill } of PUBLISHERS) {
    const rel = `skills/${skill}/SKILL.md`;
    const lines = body(read(rel)).trimEnd().split("\n").length;
    assert.ok(lines <= 100, `${rel}: the body is ${lines} lines`);
  }
});

test("/outcome skips publishing under --no-publish, and every stub caller passes it", () => {
  const outcome = read("skills/outcome/SKILL.md");
  assert.ok(
    outcome.split("\n").some((line) => line.includes("受け取る") && line.includes("`--no-publish`")),
    "skills/outcome/SKILL.md: one line says the skill receives --no-publish",
  );
  const callers = ["skills/sweep/SKILL.md", "rules/core/PREFLIGHT.md"];
  for (const rel of callers) {
    const doc = read(rel);
    assert.ok(doc.includes("`/outcome --no-publish`"), `${rel}: calls /outcome --no-publish`);
    assert.doesNotMatch(
      doc,
      /(^|[\s`(])\/outcome(?! --no-publish)\b/m,
      `${rel}: no call to /outcome without --no-publish`,
    );
  }
});

test("/dr publishes a proposed-DR edit, and its superseding path publishes once after the old DR changes", () => {
  const rel = "skills/dr/SKILL.md";
  const section = "## 既存 DR の更新";
  const doc = read(rel);
  const rows = [...doc.matchAll(/^\| (\d+) +\| (\S+) +\|(.*)$/gm)].map((m) => ({
    n: Number(m[1]),
    stage: m[2],
    text: m[3],
  }));
  const publish = rows.find((row) => row.text.includes("_lib/publish.md"));
  assert.ok(publish, `${rel}: the process table has a publish step`);
  const before = rows.find((row) => row.n === publish.n - 1);
  assert.ok(before, `${rel}: a step precedes the publish step`);

  const start = doc.indexOf(section);
  assert.ok(start >= 0, `${rel}: has ${section}`);
  const rest = doc.slice(start + section.length);
  const sectionBody = rest.slice(0, rest.search(/^## /m));
  const proposedPath = sectionBody.split("\n").find((line) => line.includes("proposed"));
  assert.ok(
    proposedPath?.includes(publish.stage),
    `${rel}: editing a proposed DR also runs ${publish.stage}`,
  );
  const steps = numberedSteps(sectionBody);
  const first = steps[0]?.text ?? "";
  assert.ok(
    first.includes(rows[0].stage) && first.includes(before.stage) && !first.includes(publish.stage),
    `${rel}: step 1 runs ${rows[0].stage} through ${before.stage}, stopping before ${publish.stage}`,
  );
  assert.ok(
    steps.at(-1)?.text.includes(publish.stage),
    `${rel}: the last step runs ${publish.stage}`,
  );
});
