import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "..", "..", "..");
const scripts = execFileSync(
  "git",
  ["ls-files", "-z", "--", ":(glob)skills/*/scripts/**/*.ts"],
  { cwd: root, encoding: "utf8" },
)
  .split("\0")
  .filter(Boolean);

test("all three skill entry points are tracked", () => {
  for (const path of [
    "skills/sweep/scripts/inspect.ts",
    "skills/scoping/scripts/verify-issue.ts",
    "skills/implement/scripts/launch.ts",
  ]) {
    assert.ok(scripts.includes(path), path);
  }
});

test("skill TypeScript files are regular files without execute permissions", () => {
  for (const path of scripts) {
    const stat = lstatSync(join(root, path));
    assert.ok(stat.isFile(), path);
    assert.equal(stat.mode & 0o111, 0, path);
  }
});

test("skill TypeScript files have no shebang", () => {
  for (const path of scripts) {
    assert.doesNotMatch(readFileSync(join(root, path), "utf8"), /^#!/, path);
  }
});
