import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { withTempRepo } from "../../_lib/tests/_git-repo.ts";
import { publishedUnaccepted } from "../scripts/turns.ts";
import { patchBetween, treeChanges } from "../scripts/tree-changes.ts";
import { preservesRestoredTests } from "../scripts/verification.ts";

function save(root: string) {
  execFileSync("git", ["add", "-A"], { cwd: root });
  return execFileSync("git", ["write-tree"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
}

test("combined diff preserves literal paths and the complete binary patch", () =>
  withTempRepo((root) => {
    const unusual = "日本語\tline\nbreak.test.ts";
    for (const name of [unusual, "deleted", "mode"])
      writeFileSync(join(root, name), "old\n");
    const before = save(root);
    writeFileSync(join(root, unusual), "new");
    unlinkSync(join(root, "deleted"));
    chmodSync(join(root, "mode"), 0o755);
    symlinkSync("mode", join(root, "link"));
    writeFileSync(join(root, "binary"), Buffer.from([0, 255, 1]));
    const after = save(root);
    const diff = (...args: string[]) =>
      execFileSync("git", ["diff", "--no-renames", ...args, before, after], {
        cwd: root,
        encoding: "utf8",
      });
    const paths = diff("--name-only", "-z").split("\0").filter(Boolean);
    const changes = treeChanges(root, before, after);
    assert.deepEqual(
      changes.map((change) => change.path),
      paths,
    );
    assert.deepEqual(patchBetween(root, before, after), {
      changes,
      patch: diff("--binary", "--no-ext-diff"),
    });
    assert.deepEqual(patchBetween(root, before, before), {
      changes: [],
      patch: "",
    });
    assert.equal(patchBetween(root, before, "unknown-tree"), null);
  }));

test("restored files only accept additions including a newly terminated last line", () =>
  withTempRepo((root) => {
    const paths = ["a\tb.test.ts", "二\n.test.ts", "unchanged.test.ts"];
    writeFileSync(join(root, paths[0]), "first\n");
    writeFileSync(join(root, paths[1]), "second");
    writeFileSync(join(root, paths[2]), "third");
    const before = save(root);
    const valid = () => preservesRestoredTests(root, before, save(root), paths);
    writeFileSync(join(root, "extra.ts"), "unrelated");
    writeFileSync(join(root, paths[0]), "first\nnew\n");
    writeFileSync(join(root, paths[1]), "second\r\nnew\n");
    assert.equal(valid(), true);
    for (const bad of [
      "second\n",
      "replacement\nnew\n",
      Buffer.from([0, 255]),
    ]) {
      writeFileSync(join(root, paths[1]), bad);
      assert.equal(valid(), false);
    }
    unlinkSync(join(root, paths[1]));
    assert.equal(valid(), false);
    assert.equal(
      preservesRestoredTests(root, before, "unknown-tree", paths),
      false,
    );
  }));

test("publication checks all literal document names against the selected tree", () =>
  withTempRepo((root) => {
    mkdirSync(join(root, "docs"));
    const paths = ["docs/文\t書.md", "docs/line\nbreak.md", "docs/[1].md"];
    for (const path of paths) writeFileSync(join(root, path), "text");
    symlinkSync(paths[0], join(root, "link.md"));
    const tree = save(root);
    unlinkSync(join(root, paths[0]));
    const check = (names: string[]) =>
      publishedUnaccepted(
        {
          assessments: {
            code: "a",
            requirements: "b",
            tests: "c",
            documentation: "d",
          },
          documents: names.map((path) => ({
            path,
            role: "current",
            reason: "source",
          })),
          handoff: [],
        },
        root,
        tree,
      );
    assert.equal(check(paths), null);
    assert.match(check([...paths, paths[1]]) ?? "", /more than once/);
    const outside = check([...paths, "link.md", "missing.md", "docs"]) ?? "";
    assert.match(outside, /link\.md.*missing\.md.*docs/);
    assert.ok(!outside.includes(paths[2]));
  }));
