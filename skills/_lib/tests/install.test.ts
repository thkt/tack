/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "../../..");

test("project instructions and skills resolve to the shared sources", () => {
  const linked = (dest: string, source: string) =>
    assert.equal(
      realpathSync(join(root, dest)),
      realpathSync(join(root, source)),
    );
  linked("CLAUDE.md", "AGENTS.md");
  const project = readFileSync(join(root, "AGENTS.md"), "utf8");
  assert.match(project, /@global\/AGENTS.md/);
  assert.doesNotMatch(project, /repos\.local\.md/);
  assert.match(project, /bin\/tack-verify\.ts/);
  const shared = readFileSync(join(root, "global/AGENTS.md"), "utf8");
  assert.match(shared, /~\/\.local\/bin\/tack-verify /);
  assert.doesNotMatch(shared, /repos\.local\.md|tack-verify\.ts/);
  for (const dir of [".agents/skills", ".claude/skills"]) {
    for (const name of [
      "discovery",
      "scoping",
      "implement",
      "sweep",
      "use-cli-scout",
      "use-cli-recall",
    ]) {
      linked(`${dir}/${name}/SKILL.md`, `skills/${name}/SKILL.md`);
    }
  }
});

test("agent instructions and onboarding distinguish development from pinned Rein", () => {
  for (const file of ["AGENTS.md", "README.md"]) {
    const text = readFileSync(join(root, file), "utf8");
    assert.ok(text.includes("repos/<名前>/"), file);
    assert.ok(text.includes("rev-parse --show-toplevel"), file);
    assert.ok(text.includes("`repos/rein/`"), file);
    assert.match(text, /`rein\/`.*固定版|固定版.*`rein\/`/);
  }
});

test("legacy personal target list remains ignored only at the root", () => {
  const ignored = execFileSync(
    "git",
    ["check-ignore", "--no-index", "repos.local.md", "nested/repos.local.md"],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  assert.equal(ignored, "repos.local.md\n");
});
