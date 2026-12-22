/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { withTempHome } from "./_cli-fixture.ts";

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

test("setup guide reports duplicate skills and preserves user links and files", () => {
  const guide = readFileSync(join(root, "docs/setup.md"), "utf8");
  const inspect = guide
    .split("## 既存設定")[1]
    ?.match(/^```sh\n([\s\S]*?)^```/m)?.[1];
  assert.ok(inspect);
  withTempHome((home) => {
    const check = () =>
      execFileSync("/bin/sh", ["-ec", inspect], {
        cwd: root,
        env: { HOME: home, PATH: "/bin:/usr/bin" },
        encoding: "utf8",
      });
    assert.equal(check(), "");
    assert.deepEqual(readdirSync(home), []);
    for (const dir of [
      ".claude/skills",
      ".agents/skills",
      ".gemini/config/skills",
    ]) {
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

for (const kind of ["absent", "file", "directory", "link", "dangling"]) {
  test(`setup guide restores the saved link only to an absent destination: ${kind}`, () => {
    const guide = readFileSync(join(root, "docs/setup.md"), "utf8");
    const restore = guide
      .split("復元時は")[1]
      ?.split("\n## ")[0]
      .match(/^```sh\n([\s\S]*?)^```/m)?.[1];
    assert.ok(restore);
    withTempHome((home) => {
      const backup = join(home, "backup");
      const saved = join(backup, "sweep");
      const source = join(root, "skills/sweep");
      const dest = join(home, ".agents/skills/sweep");
      const target = join(home, "other");
      mkdirSync(backup);
      mkdirSync(join(home, ".agents/skills"), { recursive: true });
      symlinkSync(source, saved);
      if (kind === "file") writeFileSync(dest, "personal");
      if (kind === "directory") mkdirSync(dest);
      if (kind === "link") mkdirSync(target);
      if (kind === "link" || kind === "dangling") symlinkSync(target, dest);
      const run = () =>
        execFileSync("/bin/sh", ["-ec", restore], {
          cwd: home,
          env: { HOME: home, backup, PATH: "/bin:/usr/bin" },
          stdio: "pipe",
        });
      if (kind === "absent") {
        run();
        assert.equal(readlinkSync(dest), source);
        assert.deepEqual(readdirSync(backup), []);
        return;
      }
      assert.throws(run, /復元先が存在します/);
      assert.equal(readlinkSync(saved), source);
      if (kind === "file") assert.equal(readFileSync(dest, "utf8"), "personal");
      if (kind === "directory" || kind === "link")
        assert.deepEqual(readdirSync(dest), []);
      if (kind === "link" || kind === "dangling")
        assert.equal(readlinkSync(dest), target);
    });
  });
}
