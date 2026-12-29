import { auditChanges } from "../../../scripts/verification/audit.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { withTempRepo } from "../../../../_lib/tests/fixtures/repository.ts";
import {
  patchBetween,
  treeChanges,
} from "../../../scripts/verification/changes.ts";
import { preservesRestoredTests } from "../../../scripts/verification/independent.ts";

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

test("audit retains equal-count replacements, deletions, earlier candidates and non-test changes", () =>
  withTempRepo((root) => {
    const file = join(root, "same.test.ts");
    const removed = join(root, "removed.test.ts");
    const helper = join(root, "helper");
    writeFileSync(file, "expect(value).toBe(10)");
    writeFileSync(helper, "original");
    writeFileSync(removed, "old test");
    const base = save(root);
    writeFileSync(file, "expect(value).toBe(11)");
    const previous = save(root);
    writeFileSync(file, "expect(value).toBe(12)");
    unlinkSync(removed);
    unlinkSync(helper);
    const merged = save(root);
    const ref = (tree: string) => ({
      tree,
      file: join(root, ".git", "runs.json"),
    });
    const both = auditChanges(base, merged, root, {
      independent: ref(merged),
      implementation: ref(merged),
      previous: ref(previous),
    });
    assert.deepEqual(both.other, ["helper"]);
    assert.deepEqual(
      both.versions.map((v) => [v.path, v.from]),
      [
        ["removed.test.ts", "base"],
        ["same.test.ts", "base"],
        ["same.test.ts", "previous"],
      ],
    );
    const different = auditChanges(base, merged, root, {
      independent: ref(previous),
      implementation: ref(previous),
    });
    assert.equal(different.versions.length, 3);
  }));

test("tree changes distinguish a literal replacement character from invalid UTF-8", () =>
  withTempRepo((root) => {
    const before = save(root);
    const value = "\uFFFD.test.ts";
    writeFileSync(join(root, value), "content");
    assert.equal(treeChanges(root, before, save(root))[0].path, value);
    const id = execFileSync("git", ["rev-parse", ":" + value], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    execFileSync("git", ["update-index", "-z", "--index-info"], {
      cwd: root,
      input: Buffer.concat([
        Buffer.from(`100644 ${id}\t`),
        Buffer.from([255]),
        Buffer.from(".test.ts\0"),
      ]),
    });
    const after = execFileSync("git", ["write-tree"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    assert.throws(() => treeChanges(root, before, after), /utf-8/i);
    assert.equal(patchBetween(root, before, after), null);
  }));

test("tree changes keep the last file of a raw diff larger than one MiB", () =>
  withTempRepo((root) => {
    const before = save(root);
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: root,
      input: "",
      encoding: "utf8",
    }).trim();
    const input = Array.from(
      { length: 12000 },
      (_, i) => `100644 ${blob}\tfile${String(i).padStart(5, "0")}.ts\n`,
    ).join("");
    execFileSync("git", ["update-index", "--index-info"], { cwd: root, input });
    const after = execFileSync("git", ["write-tree"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    const changes = treeChanges(root, before, after);
    assert.equal(changes.length, 12000);
    assert.equal(changes.at(-1)?.path, "file11999.ts");
  }));
