/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { withTempHome } from "./_cli-fixture.ts";

const root = join(import.meta.dirname, "../../..");
const readme = readFileSync(join(root, "README.md"), "utf8");
const install = readme.split("## 入れ方")[1].split("\n## ")[0].match(/^```sh\n([\s\S]*?)^```/m)?.[1];

for (const [agent, skills, rules] of [
  ["claude", ".claude/skills", ".claude/rules/global.md"],
  ["codex", ".agents/skills", ".codex/AGENTS.md"],
  ["agy", ".gemini/config/skills", ".gemini/AGENTS.md"],
]) {
  test(`README installs ${agent} in an empty home with working links`, () => {
    withTempHome((home) => {
      assert.ok(install);
      execFileSync("/bin/sh", ["-ec", install], { cwd: root, env: { HOME: home, agent, PATH: "/bin:/usr/bin" } });
      const linked = (dest: string, source: string) => assert.equal(realpathSync(join(home, dest)), realpathSync(join(root, source)));
      linked(rules, "global/AGENTS.md");
      for (const name of readdirSync(join(root, "skills"))) {
        if (name.startsWith("_") || name.startsWith(".")) continue;
        linked(`${skills}/${name}/SKILL.md`, `skills/${name}/SKILL.md`);
      }
      for (const doc of readdirSync(join(root, "skills/_lib")).filter((name) => name.endsWith(".md"))) {
        linked(`${skills}/_lib/${doc}`, `skills/_lib/${doc}`);
      }
      if (agent === "claude") {
        linked(".claude/settings.json", "global/settings.json");
        linked(".claude/hooks", "hooks");
      }
    });
  });
}

test("the Issue, commit, PR, and PR-comment writing docs link to prose.md", () => {
  for (const rel of [
    "skills/scoping/references/issue.md",
    "skills/sweep/SKILL.md",
    "skills/implement/references/publish.md",
  ]) {
    const links = readFileSync(join(root, rel), "utf8").matchAll(/\]\(([^)]+\.md)\)/g);
    assert.ok([...links].some(([, path]) => join(dirname(rel), path) === "skills/_lib/prose.md"), rel);
  }
});
