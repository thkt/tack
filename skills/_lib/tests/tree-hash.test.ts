import { realGit } from "./fixtures/git.ts";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import {
  chmodSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { sameIndexEntries } from "../git-index.ts";
import { git, treeHash, treeMatches } from "../gate.ts";
import { referenceTree } from "./fixtures/tree.ts";
import { GIT_ENV, withTempRepo } from "./fixtures/repository.ts";

const userIndex = (root: string) => readFileSync(join(root, ".git", "index"));

const checkedGit = (root: string, ...args: string[]) => {
  const result = git(args, root, GIT_ENV);
  assert.notEqual(result, null, args.join(" "));
  return result!;
};

test("index comparison ignores only excluded paths on either side", () => {
  const before = new Map([
    ["tracked", "a"],
    ["old", "b"],
  ]);
  const after = new Map([
    ["new", "c"],
    ["tracked", "a"],
  ]);
  assert.equal(sameIndexEntries(before, after), false);
  assert.equal(sameIndexEntries(before, after, new Set(["old"])), false);
  assert.equal(sameIndexEntries(before, after, new Set(["new"])), false);
  const excluded = new Set(["old", "new"]);
  assert.equal(sameIndexEntries(before, after, excluded), true);
  after.set("tracked", "changed");
  assert.equal(sameIndexEntries(before, after, excluded), false);
});

test("tree paths match recursive Git inventory including ignored tracked and untracked files", () => {
  withTempRepo((root) => {
    mkdirSync(join(root, "pkg"));
    writeFileSync(join(root, "pkg", "改行\n.test.ts"), "test");
    writeFileSync(join(root, "pkg.test.ts"), "sibling");
    writeFileSync(join(root, "tracked.test.ts"), "tracked");
    checkedGit(root, "add", "tracked.test.ts");
    writeFileSync(
      join(root, ".gitignore"),
      "tracked.test.ts\nignored.test.ts\n",
    );
    writeFileSync(join(root, "ignored.test.ts"), "ignored");
    symlinkSync("pkg.test.ts", join(root, "link.test.ts"));
    const paths: string[] = [];
    const tree = treeHash(root, paths);
    assert.ok(tree);
    const listed = checkedGit(root, "ls-tree", "-rz", "--name-only", tree);
    const compared: string[] = [];
    assert.ok(treeMatches(root, tree, compared));
    assert.deepEqual(compared, paths);
    assert.deepEqual(paths, listed.split("\0").filter(Boolean));
    assert.ok(paths.includes("tracked.test.ts"));
    assert.ok(!paths.includes("ignored.test.ts"));

    const alternate = join(root, ".git", "alternate-index");
    const env = { ...GIT_ENV, GIT_INDEX_FILE: alternate };
    assert.equal(git(["add", "-f", "ignored.test.ts"], root, env), "");
    checkedGit(root, "rm", "--cached", "tracked.test.ts");
    const script = `import {treeHash} from ${JSON.stringify(resolve(import.meta.dirname, "../gate.ts"))};
      const paths = []; const tree = treeHash(process.argv[1], paths);
      console.log(JSON.stringify({tree, paths}));`;
    const result = spawnSync(process.execPath, ["-e", script, root], {
      env,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const inventory = JSON.parse(result.stdout);
    assert.ok(inventory.tree);
    assert.ok(inventory.paths.includes("ignored.test.ts"));
    assert.ok(!inventory.paths.includes("tracked.test.ts"));
  });
});

test("treeHash uses the linked worktree index for ignored paths", () => {
  withTempRepo((root) => {
    writeFileSync(join(root, ".gitignore"), "ignored\n");
    checkedGit(root, "add", ".gitignore");
    checkedGit(root, "commit", "-qm", "base");
    const linked = join(root, "linked copy");
    checkedGit(root, "worktree", "add", "--detach", "-q", linked);
    writeFileSync(join(linked, "ignored"), "local");
    const clean = referenceTree(linked);
    assert.equal(treeHash(linked), clean);
    checkedGit(linked, "add", "-f", "ignored");
    const tracked = referenceTree(linked);
    assert.notEqual(tracked, clean);
    assert.equal(treeHash(linked), tracked);
    assert.equal(checkedGit(root, "ls-files"), ".gitignore");
  });
});

function transition(root: string, previous: string, changed = true) {
  const index = userIndex(root);
  const expected = changed ? referenceTree(root) : previous;
  if (changed) assert.notEqual(expected, previous);
  assert.equal(treeHash(root), expected);
  assert.deepEqual(userIndex(root), index);
  assert.equal(treeMatches(root, previous), !changed);
  assert.deepEqual(userIndex(root), index);
  return expected;
}

test("treeMatches detects equal-size edits with restored mtime, newline paths and deletion", () => {
  withTempRepo((root) => {
    const file = join(root, "tracked");
    writeFileSync(file, "base");
    checkedGit(root, "add", ".");
    checkedGit(root, "commit", "-qm", "base");
    utimesSync(file, 1_700_000_000, 1_700_000_000);
    const base = transition(root, checkedGit(root, "write-tree"), false);
    const before = statSync(file);
    writeFileSync(file, "edit");
    utimesSync(file, before.atime, before.mtime);
    assert.equal(statSync(file).size, before.size);
    assert.equal(statSync(file).mtimeMs, before.mtimeMs);
    const edited = transition(root, base);
    writeFileSync(join(root, "two\nlines"), "new");
    const added = transition(root, edited);
    rmSync(file);
    transition(root, added);
  });
});

test("treeMatches tracks ignored edits, executable mode and symlink targets", () => {
  withTempRepo((root) => {
    checkedGit(root, "config", "core.filemode", "true");
    const file = join(root, "ignored");
    writeFileSync(file, "base");
    checkedGit(root, "add", ".");
    const base = checkedGit(root, "write-tree");
    writeFileSync(join(root, ".gitignore"), "ignored\n");
    const ignored = transition(root, base);
    writeFileSync(file, "work");
    const edited = transition(root, ignored);
    chmodSync(file, 0o755);
    const executable = transition(root, edited);
    const link = join(root, "link");
    symlinkSync("missing", link);
    const linked = transition(root, executable);
    rmSync(link);
    symlinkSync("different", link);
    transition(root, linked);
    assert.equal(readFileSync(file, "utf8"), "work");
    assert.equal(statSync(file).mode & 0o111, 0o111);
  });
});

test("treeMatches detects bulk additions, an unchanged tree and deletion of an ignored tracked file", () => {
  withTempRepo((root) => {
    writeFileSync(join(root, "ignored"), "work");
    checkedGit(root, "add", ".");
    writeFileSync(join(root, ".gitignore"), "ignored\n");
    const base = referenceTree(root);
    for (let i = 0; i < 100; i++)
      writeFileSync(join(root, `new-${i}`), String(i));
    const added = transition(root, base);
    transition(root, added, false);
    rmSync(join(root, "ignored"));
    transition(root, added);
  });
});

test("partial staging preserves working content and untracking drops ignored paths", () => {
  withTempRepo((root) => {
    writeFileSync(join(root, "file"), "base");
    checkedGit(root, "add", ".");
    writeFileSync(join(root, "file"), "staged");
    checkedGit(root, "add", ".");
    writeFileSync(join(root, "file"), "working");
    const staged = checkedGit(root, "write-tree");
    const index = userIndex(root);
    const first = treeHash(root);
    assert.ok(first);
    assert.notEqual(first, staged);
    assert.deepEqual(userIndex(root), index);
    assert.equal(referenceTree(root), first);
    writeFileSync(join(root, ".gitignore"), "file\n");
    checkedGit(root, "rm", "--cached", "-f", "file");
    const untracked = userIndex(root);
    const next = treeHash(root);
    assert.ok(next);
    assert.equal(next, referenceTree(root));
    assert.notEqual(next, first);
    assert.equal(
      checkedGit(root, "ls-tree", "--name-only", next),
      ".gitignore",
    );
    assert.deepEqual(userIndex(root), untracked);
    assert.equal(readFileSync(join(root, "file"), "utf8"), "working");
  });
});

test("submodule HEAD changes use the same gitlink as a fresh index and preserve nested content", () => {
  withTempRepo((root) =>
    withTempRepo((sub) => {
      writeFileSync(join(sub, "file"), "base");
      checkedGit(sub, "add", ".");
      checkedGit(sub, "commit", "-qm", "base");
      checkedGit(
        root,
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        "-q",
        sub,
        "module",
      );
      const index = userIndex(root);
      const first = treeHash(root);
      assert.ok(first);
      assert.equal(referenceTree(root), first);
      const nested = join(root, "module");
      writeFileSync(join(nested, "file"), "edit");
      assert.equal(treeHash(root), first);
      checkedGit(nested, "add", ".");
      checkedGit(nested, "commit", "-qm", "edit");
      const next = treeHash(root);
      assert.notEqual(next, first);
      assert.equal(next, referenceTree(root));
      assert.deepEqual(userIndex(root), index);
      assert.equal(readFileSync(join(nested, "file"), "utf8"), "edit");
    }),
  );
});

test("Git failures never reuse a previous successful tree", () => {
  withTempRepo((root) => {
    writeFileSync(join(root, "file"), "base");
    checkedGit(root, "add", ".");
    assert.ok(treeHash(root));
    writeFileSync(join(root, ".gitattributes"), "file filter=broken\n");
    checkedGit(root, "config", "filter.broken.clean", "false");
    checkedGit(root, "config", "filter.broken.required", "true");
    const index = userIndex(root);
    assert.equal(treeHash(root), null);
    assert.deepEqual(userIndex(root), index);
    checkedGit(root, "config", "filter.broken.clean", "cat");
    assert.equal(treeHash(root), referenceTree(root));
  });
});

test("separate processes do not share temporary indexes", async () => {
  using directory = mkdtempDisposableSync(
    join(tmpdir(), "tree-hash-concurrent-"),
  );
  const root = directory.path;
  checkedGit(root, "init", "-q");
  writeFileSync(join(root, "file"), "content");
  checkedGit(root, "add", ".");
  const index = userIndex(root);
  const expected = treeHash(root);
  const script = `import { treeHash } from ${JSON.stringify(resolve(import.meta.dirname, "../gate.ts"))}; console.log(treeHash(process.argv[1]));`;
  const results = await Promise.all(
    Array.from({ length: 4 }, () =>
      promisify(execFile)(process.execPath, ["-e", script, root]),
    ),
  );
  for (const { stdout } of results) assert.equal(stdout.trim(), expected);
  assert.deepEqual(userIndex(root), index);
  const changed = spawnSync(process.execPath, [
    "-e",
    `require('node:fs').writeFileSync(process.argv[1], 'changed')`,
    join(root, "file"),
  ]);
  assert.equal(changed.status, 0);
  assert.notEqual(treeHash(root), expected);
});

test(
  "failed Git stages and a corrupt temporary index return null and leave the next call independent",
  { timeout: 30_000 },
  () => {
    withTempRepo((root) => {
      writeFileSync(join(root, "ignored"), "content");
      checkedGit(root, "add", ".");
      writeFileSync(join(root, ".gitignore"), "ignored\n");
      const expected = treeHash(root);
      assert.ok(expected);
      const index = userIndex(root);
      const bin = join(root, ".git", "shim");
      mkdirSync(bin);
      const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
      const shim = join(bin, "git");
      writeFileSync(
        shim,
        `#!/bin/sh
for op do
  case "$op" in ls-files|read-tree|add|update-index|write-tree) break ;; esac
done
if [ "$op" = "$FAIL_GIT" ]; then exit 1; fi
if [ "$op" = add ] && [ -n "$DROP_ONCE" ] && [ ! -e "$DROP_ONCE" ]; then
  ${quote(realGit)} "$@" || exit 1
  mv "$GIT_INDEX_FILE" "$DROP_ONCE"
  exit $?
fi
if [ "$op" = write-tree ] && [ -n "$CORRUPT_INDEX" ]; then printf corrupt > "$GIT_INDEX_FILE"; fi
exec ${quote(realGit)} "$@"
`,
        { mode: 0o755 },
      );
      const script = `import {treeHash} from ${JSON.stringify(resolve(import.meta.dirname, "../gate.ts"))}; console.log(JSON.stringify(treeHash(process.argv[1])));`;
      const invoke = (extra: NodeJS.ProcessEnv) => {
        const result = spawnSync(process.execPath, ["-e", script, root], {
          env: {
            ...process.env,
            PATH: bin + ":" + process.env.PATH,
            TMPDIR: bin,
            ...extra,
          },
          encoding: "utf8",
        });
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(userIndex(root), index);
        assert.ok(
          !readdirSync(bin).some((name) => name.startsWith("done-gate-index-")),
        );
        return JSON.parse(result.stdout) as string | null;
      };
      for (const stage of ["ls-files", "add", "update-index", "write-tree"]) {
        assert.equal(invoke({ FAIL_GIT: stage }), null, stage);
        assert.equal(invoke({}), expected, stage + " recovery");
      }
      assert.equal(invoke({ FAIL_GIT: "read-tree" }), expected);
      assert.equal(invoke({ DROP_ONCE: join(bin, "lost-index") }), null);
      assert.equal(invoke({ CORRUPT_INDEX: "1" }), null);
      assert.equal(invoke({}), expected);
    });
  },
);
