/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { withTempHome } from "./_cli-fixture.ts";

const root = join(import.meta.dirname, "../../..");

test("project instructions and skills resolve to the shared sources", () => {
  const linked = (dest: string, source: string) => assert.equal(realpathSync(join(root, dest)), realpathSync(join(root, source)));
  for (const file of ["AGENTS.md", "CLAUDE.md"]) linked(file, "global/AGENTS.md");
  for (const dir of [".agents/skills", ".claude/skills"]) {
    for (const name of ["scoping", "implement", "sweep", "use-cli-scout", "use-cli-recall"]) {
      linked(`${dir}/${name}/SKILL.md`, `skills/${name}/SKILL.md`);
    }
  }
});

test("only the root personal target list is ignored", () => {
  const ignored = execFileSync("git", ["check-ignore", "--no-index", "repos.local.md", "nested/repos.local.md"], {
    cwd: root, encoding: "utf8",
  });
  assert.equal(ignored, "repos.local.md\n");
});

test("README reports duplicate skills and preserves user links and files", () => {
  const readme = readFileSync(join(root, "README.md"), "utf8");
  const inspect = readme.split("### 既存設定")[1]?.match(/^```sh\n([\s\S]*?)^```/m)?.[1];
  assert.ok(inspect);
  withTempHome((home) => {
    const check = () => execFileSync("/bin/sh", ["-ec", inspect], {
      cwd: root, env: { HOME: home, PATH: "/bin:/usr/bin" }, encoding: "utf8",
    });
    assert.equal(check(), "");
    assert.deepEqual(readdirSync(home), []);
    for (const dir of [".claude/skills", ".agents/skills", ".gemini/config/skills"]) {
      mkdirSync(join(home, dir), { recursive: true });
      const link = join(home, dir, "sweep");
      symlinkSync(join(root, "skills/sweep"), link);
      assert.ok(check().includes(link));
      assert.equal(readlinkSync(link), join(root, "skills/sweep"));
    }
    const rules = join(home, ".gemini/AGENTS.md");
    writeFileSync(rules, "personal");
    assert.ok(check().includes(rules));
    assert.equal(readFileSync(rules, "utf8"), "personal");
  });
});
