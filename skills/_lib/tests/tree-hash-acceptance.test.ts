import { realGit } from "./_real-git.ts";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { treeHash } from "../gate_record.ts";
import { GIT_ENV, withTempRepo } from "./_git-repo.ts";

function git(root: string, args: string[], input?: string): string {
  return execFileSync("git", args, {
    cwd: root,
    env: GIT_ENV,
    input,
    encoding: "utf8",
  }).trim();
}

type Entry = { name: string; content: string; mode?: string; oid?: string };

function expectedTree(root: string, entries: Entry[]): string {
  const lines = entries
    .map(({ name, content, mode = "100644", oid }) => {
      const type = mode === "160000" ? "commit" : "blob";
      const id = oid ?? git(root, ["hash-object", "-w", "--stdin"], content);
      return `${mode} ${type} ${id}\t${name}\n`;
    })
    .sort()
    .join("");
  return git(root, ["mktree"], lines);
}

function snapshot(root: string, names: string[]) {
  return {
    index: readFileSync(join(root, ".git", "index")).toString("hex"),
    files: names.map((name) => {
      const path = join(root, name);
      const stat = lstatSync(path);
      return {
        name,
        mode: stat.mode,
        content: stat.isSymbolicLink()
          ? readlinkSync(path)
          : readFileSync(path).toString("hex"),
      };
    }),
  };
}

function verify(root: string, entries: Entry[]) {
  const names = entries
    .filter((entry) => entry.mode !== "160000")
    .map((entry) => entry.name);
  const before = snapshot(root, names);
  const expected = expectedTree(root, entries);
  for (let repeat = 0; repeat < 3; repeat++)
    assert.equal(treeHash(root), expected);
  assert.deepEqual(snapshot(root, names), before);
}

test("treeHash preserves mixed index/worktree state across unchanged, small and large edits", () => {
  withTempRepo((root) => {
    const entries = Array.from({ length: 100 }, (_, index) => ({
      name: `file-${index}`,
      content: `base-${index}\n`,
    }));
    for (const entry of entries)
      writeFileSync(join(root, entry.name), entry.content);
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "fixture"]);
    entries.push({ name: "untracked", content: "new\n" });
    writeFileSync(join(root, "untracked"), "new\n");
    const verifyFiles = () => {
      const names = entries.map(({ name, content }) => {
        assert.equal(readFileSync(join(root, name), "utf8"), content);
        return name;
      });
      const ids = git(root, [
        "hash-object",
        "-w",
        "--no-filters",
        "--",
        ...names,
      ]).split("\n");
      assert.equal(ids.length, entries.length);
      verify(
        root,
        entries.map((entry, i) => ({ ...entry, oid: ids[i] })),
      );
    };
    verifyFiles();
    entries[0].content = "small edit\n";
    writeFileSync(join(root, entries[0].name), entries[0].content);
    verifyFiles();
    for (const entry of entries) {
      entry.content = `bulk-${entry.name}\n`;
      writeFileSync(join(root, entry.name), entry.content);
    }
    verifyFiles();
  });
});

test("treeHash detects equal-size content with restored mtime and an untracked addition after warming", () => {
  withTempRepo((root) => {
    const path = join(root, "tracked");
    writeFileSync(path, "aaaa");
    git(root, ["add", "."]);
    const stamp = new Date("2026-01-01T00:00:00Z");
    utimesSync(path, stamp, stamp);
    verify(root, [{ name: "tracked", content: "aaaa" }]);
    writeFileSync(path, "bbbb");
    utimesSync(path, stamp, stamp);
    assert.equal(lstatSync(path).size, 4);
    assert.equal(lstatSync(path).mtimeMs, stamp.getTime());
    verify(root, [{ name: "tracked", content: "bbbb" }]);
    writeFileSync(join(root, "later"), "added");
    verify(root, [
      { name: "tracked", content: "bbbb" },
      { name: "later", content: "added" },
    ]);
  });
});

test("treeHash includes tracked files later ignored, unstaged portions and deletions without changing index bytes", () => {
  withTempRepo((root) => {
    writeFileSync(join(root, "tracked"), "base\n");
    writeFileSync(join(root, "deleted"), "remove\n");
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "fixture"]);
    verify(root, [
      { name: "tracked", content: "base\n" },
      { name: "deleted", content: "remove\n" },
    ]);
    writeFileSync(join(root, "tracked"), "staged\n");
    git(root, ["add", "tracked"]);
    writeFileSync(join(root, "tracked"), "unstaged\n");
    writeFileSync(join(root, ".gitignore"), "tracked\nignored\n");
    writeFileSync(join(root, "ignored"), "must remain untouched\n");
    rmSync(join(root, "deleted"));
    const before = snapshot(root, ["tracked", ".gitignore", "ignored"]);
    verify(root, [
      { name: "tracked", content: "unstaged\n" },
      { name: ".gitignore", content: "tracked\nignored\n" },
    ]);
    assert.equal(existsSync(join(root, "deleted")), false);
    assert.deepEqual(
      snapshot(root, ["tracked", ".gitignore", "ignored"]),
      before,
    );
    assert.equal(lstatSync(join(root, "ignored")).isFile(), true);
  });
});

test("a corrupted temporary Git index cannot produce a successful wrong tree", (context) => {
  withTempRepo((root) => {
    writeFileSync(join(root, "tracked"), "old\n");
    git(root, ["add", "."]);
    const expected = expectedTree(root, [
      { name: "tracked", content: "new\n" },
    ]);
    const bin = join(root, ".git", "corrupting-bin");
    const marker = join(root, ".git", "corruption-observed");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh
case " $* " in
  *" write-tree "*)
    if [ -n "$GIT_INDEX_FILE" ] && [ "$GIT_INDEX_FILE" != "$TREE_HASH_USER_INDEX" ]; then
      printf 'corrupted temporary index' > "$GIT_INDEX_FILE"
      printf 'injected' > "$TREE_HASH_MARKER"
    fi
    ;;
esac
exec "$TREE_HASH_REAL_GIT" "$@"
`,
      { mode: 0o755 },
    );
    const source = `
      import { treeHash } from ${JSON.stringify(resolve(import.meta.dirname, "../gate_record.ts"))};
      import { writeFileSync } from "node:fs";
      const root = ${JSON.stringify(root)};
      treeHash(root);
      writeFileSync(root + "/tracked", "new\\n");
      process.env.PATH = ${JSON.stringify(bin)} + ":" + process.env.PATH;
      try { console.log(JSON.stringify({ tree: treeHash(root) })); }
      catch { console.log(JSON.stringify({ rejected: true })); }
    `;
    const index = readFileSync(join(root, ".git", "index"));
    const result = JSON.parse(
      execFileSync(process.execPath, ["-e", source], {
        encoding: "utf8",
        env: {
          ...process.env,
          TREE_HASH_REAL_GIT: realGit,
          TREE_HASH_USER_INDEX: join(root, ".git", "index"),
          TREE_HASH_MARKER: marker,
        },
      }).trim(),
    ) as { tree?: string | null; rejected?: boolean };
    assert.deepEqual(readFileSync(join(root, ".git", "index")), index);
    assert.equal(readFileSync(join(root, "tracked"), "utf8"), "new\n");
    if (!existsSync(marker)) {
      context.skip(
        "No temporary GIT_INDEX_FILE reached write-tree; corruption was not exercised",
      );
      return;
    }
    assert.ok(
      result.rejected === true ||
        result.tree === null ||
        result.tree === expected,
      JSON.stringify(result),
    );
  });
});

test("treeHash detects executable mode and symlink target changes after warming", () => {
  withTempRepo((root) => {
    git(root, ["config", "core.filemode", "true"]);
    writeFileSync(join(root, "run"), "echo ok\n");
    symlinkSync("missing-one", join(root, "link"));
    git(root, ["add", "."]);
    verify(root, [
      { name: "run", content: "echo ok\n" },
      { name: "link", content: "missing-one", mode: "120000" },
    ]);
    chmodSync(join(root, "run"), 0o755);
    rmSync(join(root, "link"));
    symlinkSync("missing-two", join(root, "link"));
    verify(root, [
      { name: "run", content: "echo ok\n", mode: "100755" },
      { name: "link", content: "missing-two", mode: "120000" },
    ]);
  });
});

test("treeHash records the checked out submodule commit and preserves both indexes", () => {
  withTempRepo((root) => {
    const child = join(root, "module");
    mkdirSync(child);
    git(child, ["init", "-q"]);
    writeFileSync(join(child, "value"), "one\n");
    git(child, ["add", "."]);
    git(child, ["commit", "-qm", "one"]);
    const first = git(child, ["rev-parse", "HEAD"]);
    const modules = '[submodule "module"]\n\tpath = module\n\turl = ./module\n';
    writeFileSync(join(root, ".gitmodules"), modules);
    git(root, ["add", ".gitmodules"]);
    git(root, [
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${first},module`,
    ]);
    const entries = (oid: string): Entry[] => [
      { name: ".gitmodules", content: modules },
      { name: "module", content: "", mode: "160000", oid },
    ];
    verify(root, entries(first));
    writeFileSync(join(child, "value"), "two\n");
    git(child, ["add", "."]);
    git(child, ["commit", "-qm", "two"]);
    const before = snapshot(child, ["value"]);
    verify(root, entries(git(child, ["rev-parse", "HEAD"])));
    assert.deepEqual(snapshot(child, ["value"]), before);
  });
});

test("simultaneous treeHash processes return the current tree without changing the index", async () => {
  const root = mkdtempSync(join(tmpdir(), "tree-hash-concurrent-"));
  try {
    git(root, ["init", "-q"]);
    writeFileSync(join(root, "tracked"), "old\n");
    git(root, ["add", "."]);
    verify(root, [{ name: "tracked", content: "old\n" }]);
    writeFileSync(join(root, "tracked"), "current\n");
    const expected = expectedTree(root, [
      { name: "tracked", content: "current\n" },
    ]);
    const before = snapshot(root, ["tracked"]);
    const source = `import { treeHash } from ${JSON.stringify(resolve(import.meta.dirname, "../gate_record.ts"))}; console.log(treeHash(${JSON.stringify(root)}));`;
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        promisify(execFile)(process.execPath, ["-e", source]),
      ),
    );
    for (const { stdout } of results) assert.equal(stdout.trim(), expected);
    assert.deepEqual(snapshot(root, ["tracked"]), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("treeHash cannot return a warmed old tree when Git fails after a content change", () => {
  withTempRepo((root) => {
    writeFileSync(join(root, "tracked"), "old\n");
    git(root, ["add", "."]);
    const expected = expectedTree(root, [
      { name: "tracked", content: "new\n" },
    ]);
    const bin = join(root, ".git", "failing-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 73\n", { mode: 0o755 });
    const source = `
      import { treeHash } from ${JSON.stringify(resolve(import.meta.dirname, "../gate_record.ts"))};
      import { writeFileSync } from "node:fs";
      const root = ${JSON.stringify(root)};
      treeHash(root);
      writeFileSync(root + "/tracked", "new\\n");
      process.env.PATH = ${JSON.stringify(bin)};
      try { console.log(JSON.stringify({ tree: treeHash(root) })); }
      catch { console.log(JSON.stringify({ rejected: true })); }
    `;
    const index = readFileSync(join(root, ".git", "index"));
    const result = JSON.parse(
      execFileSync(process.execPath, ["-e", source], {
        encoding: "utf8",
      }).trim(),
    ) as { tree?: string | null; rejected?: boolean };
    assert.ok(
      result.rejected === true ||
        result.tree === null ||
        result.tree === expected,
      JSON.stringify(result),
    );
    assert.deepEqual(readFileSync(join(root, ".git", "index")), index);
    assert.equal(readFileSync(join(root, "tracked"), "utf8"), "new\n");
  });
});

test("treeHash preserves an existing user index lock and never reports an old tree", () => {
  withTempRepo((root) => {
    writeFileSync(join(root, "tracked"), "old\n");
    git(root, ["add", "."]);
    verify(root, [{ name: "tracked", content: "old\n" }]);
    writeFileSync(join(root, "tracked"), "new\n");
    const expected = expectedTree(root, [
      { name: "tracked", content: "new\n" },
    ]);
    const before = snapshot(root, ["tracked"]);
    writeFileSync(
      join(root, ".git", "index.lock"),
      "another process owns this lock\n",
    );
    let returned: string | null | undefined;
    let rejected = false;
    try {
      returned = treeHash(root);
    } catch {
      rejected = true;
    }
    assert.ok(rejected || returned === null || returned === expected);
    assert.deepEqual(snapshot(root, ["tracked"]), before);
    assert.equal(
      readFileSync(join(root, ".git", "index.lock"), "utf8"),
      "another process owns this lock\n",
    );
  });
});

for (const operation of ["add", "update-index"] as const) {
  test(`treeHash rejects selective ${operation} failure after successful Git inventory`, () => {
    withTempRepo((root) => {
      writeFileSync(join(root, "tracked"), "old\n");
      git(root, ["add", "."]);
      verify(root, [{ name: "tracked", content: "old\n" }]);
      writeFileSync(join(root, "tracked"), "new\n");
      writeFileSync(join(root, ".gitignore"), "tracked\n");
      const expected = expectedTree(root, [
        { name: "tracked", content: "new\n" },
        { name: ".gitignore", content: "tracked\n" },
      ]);
      const before = snapshot(root, ["tracked", ".gitignore"]);
      const bin = join(root, ".git", "selective-bin");
      const marker = join(root, ".git", "selective-operations");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "git"),
        `#!/bin/sh
for op do
  case "$op" in ls-files|read-tree|add|update-index|write-tree) break ;; esac
done
printf '%s\\n' "$op" >> "$TREE_HASH_OPERATIONS"
[ "$op" = "$TREE_HASH_FAIL_OPERATION" ] && exit 73
exec "$TREE_HASH_REAL_GIT" "$@"
`,
        { mode: 0o755 },
      );
      const source = `import {treeHash} from ${JSON.stringify(resolve(import.meta.dirname, "../gate_record.ts"))};
try {console.log(JSON.stringify({tree:treeHash(${JSON.stringify(root)})}));}
catch {console.log(JSON.stringify({rejected:true}));}`;
      const result = JSON.parse(
        execFileSync(process.execPath, ["-e", source], {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: bin + ":" + process.env.PATH,
            TREE_HASH_OPERATIONS: marker,
            TREE_HASH_FAIL_OPERATION: operation,
            TREE_HASH_REAL_GIT: realGit,
          },
        }).trim(),
      ) as { tree?: string | null; rejected?: boolean };
      const operations = existsSync(marker)
        ? readFileSync(marker, "utf8").trim().split("\n")
        : [];
      if (!operations.includes(operation))
        assert.equal(
          result.tree,
          expected,
          "an unused Git operation must still yield the current tree",
        );
      console.log(
        JSON.stringify({ selectiveFailure: operation, operations, result }),
      );
      assert.ok(
        result.rejected || result.tree === null || result.tree === expected,
        JSON.stringify(result),
      );
      assert.deepEqual(snapshot(root, ["tracked", ".gitignore"]), before);
    });
  });
}
