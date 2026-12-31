import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const root = join(import.meta.dirname, "..", "..", "..");
const entries = [
  "skills/sweep/scripts/inspect.ts",
  "skills/scoping/scripts/verify-issue.ts",
  "skills/implement/scripts/launch.ts",
];

test("all three skill entry points are tracked and present", () => {
  execFileSync("git", ["ls-files", "--error-unmatch", "--", ...entries], {
    cwd: root,
  });
  for (const path of entries)
    assert.ok(lstatSync(join(root, path)).isFile(), path);
});

test("skill TypeScript files are regular files without execute permissions or shebangs", () => {
  const scripts = execFileSync(
    "git",
    [
      "ls-files",
      "-coz",
      "--exclude-standard",
      "--",
      ":(glob)skills/*/scripts/**/*.ts",
    ],
    { cwd: root, encoding: "utf8" },
  );
  for (const path of scripts.split("\0").filter(Boolean)) {
    const file = join(root, path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    assert.ok(stat.isFile(), path);
    assert.equal(stat.mode & 0o111, 0, path);
    assert.doesNotMatch(readFileSync(file, "utf8"), /^#!/, path);
  }
});
