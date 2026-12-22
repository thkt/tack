/// <reference types="node" />
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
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
import {
  commitOf,
  gateLocation,
  git,
  headCommitOf,
  headOf,
  matchesHead,
  treeHash,
} from "../gate_record.ts";
import { referenceTree } from "./_reference-tree.ts";
import { GIT_ENV, withTempRepo } from "./_git-repo.ts";

const userIndex = (root: string) => readFileSync(join(root, ".git", "index"));

const checkedGit = (root: string, ...args: string[]) => {
  const result = git(args, root, GIT_ENV);
  assert.notEqual(result, null, args.join(" "));
  return result!;
};

test("a gate location follows a worktree that is moved, removed or replaced at the same path", () => {
  withTempRepo((temporary) => {
    const root = realpathSync(temporary);
    writeFileSync(join(root, "file"), "base");
    checkedGit(root, "add", ".");
    checkedGit(root, "commit", "-qm", "base");
    const [work, away] = [join(root, "work"), join(root, "away")];
    const located = (path: string) => {
      const [top, dir, common] = checkedGit(
        path,
        "rev-parse",
        "--show-toplevel",
        "--path-format=absolute",
        "--git-path",
        "agent-gate",
        "--git-common-dir",
      ).split("\n");
      const gate = gateLocation(path);
      assert.deepEqual(gate, { root: top, dir, common });
      assert.deepEqual(gateLocation(path), gate);
      return gate!.dir;
    };
    located(root);
    located(join(root, ".git", ".."));
    checkedGit(root, "worktree", "add", "-q", "--detach", work);
    const first = located(work);
    checkedGit(root, "worktree", "move", work, away);
    assert.equal(gateLocation(work), null);
    assert.equal(located(away), first);
    checkedGit(root, "worktree", "add", "-q", "--detach", work);
    assert.notEqual(located(work), first);
    checkedGit(root, "worktree", "remove", "--force", work);
    assert.equal(gateLocation(work), null);
    mkdirSync(work);
    assert.equal(
      gateLocation(work)?.root,
      checkedGit(work, "rev-parse", "--show-toplevel"),
    );
  });
});

for (const format of ["files", "reftable"])
  test(`HEAD matches Git for branches, packed refs, detached work and an unborn branch in ${format}`, () => {
    withTempRepo((parent) => {
      const root = join(parent, "repository");
      checkedGit(parent, "init", "-q", "--ref-format=" + format, root);
      const same = () => {
        const expected = git(["rev-parse", "HEAD"], root);
        assert.equal(headCommitOf(root), expected);
        const ref = git(["rev-parse", "--symbolic-full-name", "HEAD"], root);
        assert.deepEqual(
          headOf(root),
          expected && { commit: expected, ref: ref || "HEAD" },
        );
        if (expected) {
          const read = commitOf(root, expected)!;
          const format = ["log", "-1", "--format=%T %P", expected];
          assert.equal(
            [read.tree, ...read.parents].join(" "),
            checkedGit(root, ...format).trim(),
          );
        }
        return expected;
      };
      assert.equal(same(), null);
      const commit = (name: string) => {
        checkedGit(root, "commit", "-q", "--allow-empty", "-m", name);
        return same();
      };
      const first = commit("first");
      assert.notEqual(commit("second"), first);
      checkedGit(root, "pack-refs", "--all");
      same();
      assert.notEqual(commit("third"), first);
      checkedGit(root, "switch", "-qc", "topic/nested", first!);
      assert.equal(same(), first);
      checkedGit(root, "switch", "-q", "--detach");
      assert.equal(same(), first);
      const work = join(parent, "work");
      checkedGit(root, "worktree", "add", "-qb", "other", work);
      checkedGit(work, "commit", "-q", "--allow-empty", "-m", "other");
      assert.equal(headCommitOf(work), checkedGit(work, "rev-parse", "HEAD"));
      assert.notEqual(headCommitOf(work), first);
      checkedGit(root, "symbolic-ref", "refs/heads/alias", "refs/heads/other");
      checkedGit(root, "symbolic-ref", "HEAD", "refs/heads/alias");
      assert.equal(same(), headCommitOf(work));
    });
  });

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
    assert.deepEqual(paths, listed.split("\0").filter(Boolean));
    assert.ok(paths.includes("tracked.test.ts"));
    assert.ok(!paths.includes("ignored.test.ts"));
  });
});

test("fresh and tree-seeded indexes agree across working tree transitions without changing the user index", () => {
  withTempRepo((root) => {
    writeFileSync(join(root, "tracked"), "base");
    writeFileSync(join(root, "ignored"), "base");
    checkedGit(root, "add", ".");
    checkedGit(root, "commit", "-qm", "base");
    const original = userIndex(root);
    let previous = "";
    const compare = (changed: boolean) => {
      const expected = referenceTree(root);
      assert.ok(expected);
      assert.equal(treeHash(root), expected);
      assert.equal(referenceTree(root, previous), expected);
      if (previous) assert.equal(expected !== previous, changed);
      assert.deepEqual(userIndex(root), original);
      previous = expected;
    };
    utimesSync(join(root, "tracked"), 1_700_000_000, 1_700_000_000);
    compare(false);
    compare(false);
    const file = join(root, "tracked");
    const before = statSync(file);
    writeFileSync(file, "edit");
    utimesSync(file, before.atime, before.mtime);
    assert.equal(statSync(file).size, before.size);
    assert.equal(statSync(file).mtimeMs, before.mtimeMs);
    compare(true);
    writeFileSync(join(root, "two\nlines"), "new");
    compare(true);
    writeFileSync(join(root, ".gitignore"), "ignored\n");
    compare(true);
    writeFileSync(join(root, "ignored"), "work");
    compare(true);
    rmSync(file);
    compare(true);
    chmodSync(join(root, "ignored"), 0o755);
    checkedGit(root, "config", "core.filemode", "true");
    compare(true);
    symlinkSync("missing", join(root, "link"));
    compare(true);
    rmSync(join(root, "link"));
    symlinkSync("different", join(root, "link"));
    compare(true);
    for (let i = 0; i < 100; i++)
      writeFileSync(join(root, `new-${i}`), String(i));
    compare(true);
    compare(false);
    assert.equal(readFileSync(join(root, "ignored"), "utf8"), "work");
    assert.equal(statSync(join(root, "ignored")).mode & 0o111, 0o111);
    rmSync(join(root, "ignored"));
    compare(true);
  });
});

test("partial staging preserves working content; tree seeding is rejected when tracking and ignore rules change", () => {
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
    assert.notEqual(referenceTree(root, first), treeHash(root));
    assert.equal(treeHash(root), referenceTree(root));
    assert.notEqual(treeHash(root), first);
    assert.deepEqual(userIndex(root), untracked);
    assert.equal(readFileSync(join(root, "file"), "utf8"), "working");
  });
});

const withPath = <T>(path: string, run: () => T): T => {
  const { PATH } = process.env;
  process.env.PATH = path;
  try {
    return run();
  } finally {
    process.env.PATH = PATH;
  }
};

const looseObject = (root: string, id: string) =>
  join(root, ".git", "objects", id.slice(0, 2), id.slice(2));

test("a plain repository is located without Git, and any other layout is left to Git", () => {
  withTempRepo((temporary) => {
    const parent = realpathSync(temporary);
    const layout = (
      name: string,
      change: (root: string) => void,
      plain = false,
    ) => {
      const root = join(parent, name);
      checkedGit(parent, "init", "-q", root);
      checkedGit(root, "commit", "-q", "--allow-empty", "-m", "base");
      change(root);
      const ask = (...query: string[]) =>
        git(["rev-parse", "--path-format=absolute", ...query], root);
      const top = ask("--show-toplevel");
      const dir = ask("--git-path", "agent-gate");
      const common = ask("--git-common-dir");
      const expected = top && dir && common ? { root: top, dir, common } : null;
      const alone = withPath("/nonexistent", () => gateLocation(root));
      assert.deepEqual(alone, plain ? expected : null, name);
      assert.deepEqual(gateLocation(root), expected, name);
      return root;
    };
    const plain = layout("plain", () => {}, true);
    symlinkSync(plain, join(parent, "linked"));
    assert.equal(gateLocation(join(parent, "linked"))?.root, plain);
    assert.equal(gateLocation(join(plain, ".git"))?.root, undefined);
    mkdirSync(join(plain, "sub"));
    assert.equal(gateLocation(join(plain, "sub"))?.root, plain);
    const config =
      (...values: string[]) =>
      (root: string) => {
        checkedGit(root, "config", ...values);
      };
    const inGit = (root: string, name: string) => join(root, ".git", name);
    layout("elsewhere", config("core.worktree", plain));
    layout("bare", config("core.bare", "true"));
    layout("newer", config("core.repositoryformatversion", "5"));
    layout("extended", config("extensions.partialClone", "origin"));
    layout("included", config("include.path", inGit(plain, "config")));
    layout("no head", (root) => writeFileSync(inGit(root, "HEAD"), "broken"));
    layout("no objects", (root) =>
      rmSync(inGit(root, "objects"), { recursive: true }),
    );
    process.env.GIT_WORK_TREE = plain;
    try {
      layout("environment", () => {});
    } finally {
      delete process.env.GIT_WORK_TREE;
    }
  });
});

test("a stored commit is read without Git, and altered history or a damaged object is left to Git", () => {
  withTempRepo((temporary) => {
    const parent = realpathSync(temporary);
    const origin = join(parent, "origin");
    checkedGit(parent, "init", "-q", origin);
    for (const name of ["first", "second", "third"]) {
      writeFileSync(join(origin, "file"), name);
      checkedGit(origin, "add", ".");
      checkedGit(origin, "commit", "-qm", name + "\n\nparent " + name);
    }
    const head = checkedGit(origin, "rev-parse", "HEAD");
    const copy = (name: string, ...options: string[]) => {
      const root = join(parent, name);
      checkedGit(parent, "init", "-q", root);
      checkedGit(root, "fetch", "-q", ...options, origin, "HEAD");
      return root;
    };
    const expected = (root: string) =>
      git(["log", "-1", "--no-show-signature", "--format=%T %P", head], root)
        ?.trim()
        .split(" ");
    const flat = (found: ReturnType<typeof commitOf>) =>
      found ? [found.tree, ...found.parents] : undefined;
    const alone = (root: string) =>
      flat(withPath("/nonexistent", () => commitOf(root, head)));
    for (const [name, options] of [
      ["full", []],
      ["shallow", ["--depth=1"]],
    ] as [string, string[]][]) {
      const root = copy(name, ...options);
      assert.deepEqual(alone(root), expected(root), name);
      assert.equal(expected(root)!.length, name === "full" ? 2 : 1);
    }
    const changes: [string, (root: string) => void][] = [
      [
        "replaced",
        (root) => checkedGit(root, "replace", "--graft", head, head + "~2"),
      ],
      [
        "packed replacement",
        (root) => {
          checkedGit(root, "replace", "--graft", head, head + "~2");
          checkedGit(root, "pack-refs", "--all");
        },
      ],
      [
        "grafted",
        (root) => writeFileSync(join(root, ".git/info/grafts"), head + "\n"),
      ],
      [
        "damaged",
        (root) => {
          const path = looseObject(root, head);
          chmodSync(path, 0o644);
          writeFileSync(path, readFileSync(path).subarray(1));
        },
      ],
      [
        "another object",
        (root) => {
          const path = looseObject(root, head);
          chmodSync(path, 0o644);
          const other = checkedGit(root, "rev-parse", head + "~");
          writeFileSync(path, readFileSync(looseObject(root, other)));
        },
      ],
    ];
    for (const [name, change] of changes) {
      const root = copy(name);
      change(root);
      assert.equal(alone(root), undefined, name);
      assert.deepEqual(flat(commitOf(root, head)), expected(root), name);
    }
  });
});

test("committed work is measured without Git only when adding every file could not change it", () => {
  const filters = "*.txt filter=upper\n";
  const cases: [
    name: string,
    alone: boolean,
    files: Record<string, string>,
    change: (root: string) => void,
  ][] = [
    ["committed", true, {}, () => {}],
    ["edited", false, {}, (root) => writeFileSync(join(root, "a.txt"), "b")],
    ["untracked", false, {}, (root) => writeFileSync(join(root, "b"), "b")],
    ["executable", false, {}, (root) => chmodSync(join(root, "a.txt"), 0o755)],
    ["removed", false, {}, (root) => rmSync(join(root, "a.txt"))],
    [
      "staged only",
      false,
      {},
      (root) => {
        writeFileSync(join(root, "a.txt"), "staged");
        checkedGit(root, "add", ".");
      },
    ],
    [
      "line endings",
      false,
      { "a.txt": "crlf\r\n" },
      (root) => checkedGit(root, "config", "core.autocrlf", "true"),
    ],
    [
      "file modes",
      false,
      {},
      (root) => {
        chmodSync(join(root, "a.txt"), 0o755);
        checkedGit(root, "commit", "-qam", "mode");
        checkedGit(root, "config", "core.fileMode", "false");
      },
    ],
    [
      "tracked attributes",
      false,
      { ".gitattributes": filters },
      (root) => checkedGit(root, "config", "filter.upper.clean", "tr a-z A-Z"),
    ],
    [
      "private attributes",
      false,
      {},
      (root) => {
        writeFileSync(join(root, ".git/info/attributes"), filters);
        checkedGit(root, "config", "filter.upper.clean", "tr a-z A-Z");
      },
    ],
    [
      "configured attributes",
      false,
      {},
      (root) => {
        const path = join(root, ".git", "other-attributes");
        writeFileSync(path, filters);
        checkedGit(root, "config", "core.attributesFile", path);
        checkedGit(root, "config", "filter.upper.clean", "tr a-z A-Z");
      },
    ],
  ];
  for (const [name, alone, files, change] of cases) {
    withTempRepo((root) => {
      mkdirSync(join(root, "sub"));
      writeFileSync(join(root, "a.txt"), name);
      writeFileSync(join(root, "sub", "file"), name);
      for (const [path, text] of Object.entries(files))
        writeFileSync(join(root, path), text);
      checkedGit(root, "add", ".");
      checkedGit(root, "commit", "-qm", name);
      change(root);
      const paths: string[] = [];
      const tree = withPath("/nonexistent", () => treeHash(root, paths));
      assert.equal(tree !== null, alone, name);
      if (alone)
        assert.deepEqual(paths, checkedGit(root, "ls-files").split("\n"));
      assert.equal(treeHash(root), referenceTree(root), name);
      if (alone) assert.equal(tree, referenceTree(root));
    });
  }
});

test("identical content returns its measured tree and paths without Git, and any edit needs Git again", () => {
  withTempRepo((root) => {
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "sub", "file"), "base");
    writeFileSync(join(root, "tool"), "run");
    symlinkSync("tool", join(root, "link"));
    checkedGit(root, "add", ".");
    const measuredPaths: string[] = [];
    const first = treeHash(root, measuredPaths);
    assert.equal(first, referenceTree(root));
    const reused = () => {
      const paths: string[] = [];
      const tree = withPath("/nonexistent", () => treeHash(root, paths));
      if (tree) assert.deepEqual(paths, measuredPaths);
      return tree;
    };
    assert.equal(reused(), first);
    const file = join(root, "sub", "file");
    const { atime, mtime } = statSync(file);
    const edits: [edit: () => void, undo: () => void][] = [
      [() => writeFileSync(file, "edit"), () => writeFileSync(file, "base")],
      [
        () => chmodSync(join(root, "tool"), 0o755),
        () => chmodSync(join(root, "tool"), 0o644),
      ],
      [
        () => writeFileSync(join(root, "added"), ""),
        () => rmSync(join(root, "added")),
      ],
      [
        () => {
          rmSync(join(root, "link"));
          symlinkSync("else", join(root, "link"));
        },
        () => {
          rmSync(join(root, "link"));
          symlinkSync("tool", join(root, "link"));
        },
      ],
      [() => rmSync(file), () => writeFileSync(file, "base")],
    ];
    for (const [edit, undo] of edits) {
      edit();
      if (existsSync(file)) utimesSync(file, atime, mtime);
      assert.equal(reused(), null);
      undo();
      assert.equal(reused(), first);
    }
  });
});

test("the same files give a new tree when exclusions, attributes, configuration or tracking change", () => {
  withTempRepo((root) => {
    const info = join(root, ".git", "info");
    mkdirSync(info, { recursive: true });
    checkedGit(root, "read-tree", "--empty");
    writeFileSync(join(root, "lines"), "a\r\nb\r\n");
    writeFileSync(join(root, "extra"), "extra");
    let previous = treeHash(root);
    const changed = () => {
      const tree = treeHash(root);
      assert.equal(tree, referenceTree(root));
      assert.notEqual(tree, previous);
      previous = tree;
    };
    writeFileSync(join(info, "exclude"), "extra\n");
    changed();
    checkedGit(root, "add", "-f", "extra");
    changed();
    writeFileSync(join(info, "attributes"), "lines text\n");
    changed();
    rmSync(join(info, "attributes"));
    changed();
    checkedGit(root, "config", "core.autocrlf", "input");
    changed();
  });
});

test("work matches HEAD exactly when Git reports nothing to commit for measured work", () => {
  withTempRepo((root) => {
    const file = join(root, "file");
    const write = (text: string) => () => writeFileSync(file, text);
    const run =
      (...args: string[]) =>
      () => {
        checkedGit(root, ...args);
      };
    writeFileSync(join(root, ".gitignore"), "ignored\n");
    write("base")();
    run("add", ".")();
    run("commit", "-qm", "base")();
    assert.equal(matchesHead(root), false);
    const steps: [string, boolean, () => void][] = [
      ["committed", true, () => {}],
      ["edited", false, write("next")],
      ["staged", false, run("add", ".")],
      ["restored with a staged edit", false, write("base")],
      ["unstaged", true, run("reset", "-q")],
      ["executable", false, () => chmodSync(file, 0o755)],
      ["mode restored", true, () => chmodSync(file, 0o644)],
      ["ignored", true, () => writeFileSync(join(root, "ignored"), "x")],
      ["untracked", false, () => writeFileSync(join(root, "extra"), "x")],
      ["added", false, run("add", ".")],
      ["committed again", true, run("commit", "-qm", "extra")],
      ["HEAD moved", false, run("reset", "-q", "--soft", "HEAD~")],
      ["branch moved back", true, run("reset", "-q", "--soft", "ORIG_HEAD")],
      ["removed", false, () => rmSync(join(root, "extra"))],
    ];
    for (const [name, clean, change] of steps) {
      change();
      assert.ok(treeHash(root), name);
      assert.equal(checkedGit(root, "status", "--porcelain") === "", clean);
      assert.equal(matchesHead(root), clean, name);
    }
  });
});

test("a tree that depends on more than the files is measured every time", () => {
  withTempRepo((parent) => {
    const root = join(parent, "repository");
    checkedGit(parent, "init", "-q", root);
    writeFileSync(join(parent, "outside"), "first");
    writeFileSync(join(root, ".gitattributes"), "a filter=outside\n");
    writeFileSync(join(root, "a"), "a");
    checkedGit(root, "add", ".gitattributes");
    checkedGit(root, "config", "filter.outside.clean", "cat ../outside");
    const first = treeHash(root);
    assert.equal(first, referenceTree(root));
    writeFileSync(join(parent, "outside"), "second");
    assert.notEqual(treeHash(root), first);
    assert.equal(treeHash(root), referenceTree(root));
  });
});

test("a file missing while Git reads the work does not become the tree of the restored work", () => {
  withTempRepo((root) => {
    writeFileSync(join(root, "a"), "a");
    writeFileSync(join(root, "b"), "b");
    checkedGit(root, "add", ".");
    const bin = join(root, ".git", "bin");
    mkdirSync(bin);
    const { PATH } = process.env;
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\nrm -f b\nPATH='${PATH}' exec git "$@"\n`,
      { mode: 0o755 },
    );
    const partial = withPath(`${bin}:${PATH}`, () => treeHash(root));
    assert.equal(partial, referenceTree(root));
    writeFileSync(join(root, "b"), "b");
    assert.notEqual(treeHash(root), partial);
    assert.equal(treeHash(root), referenceTree(root));
  });
});

test("a measured tree is used in another repository or after a loss only when Git can read its objects there", () => {
  withTempRepo((parent) => {
    const [first, second] = ["first", "second"].map((name) => {
      const root = join(parent, name);
      checkedGit(parent, "init", "-q", root);
      checkedGit(root, "read-tree", "--empty");
      writeFileSync(join(root, "file"), "content");
      return root;
    }) as [string, string];
    const tree = treeHash(first)!;
    const complete = (root: string) => {
      assert.equal(treeHash(root), tree);
      assert.equal(
        checkedGit(root, "cat-file", "-p", tree + ":file"),
        "content",
      );
    };
    complete(first);
    mkdirSync(join(second, ".git", "objects", tree.slice(0, 2)));
    copyFileSync(looseObject(first, tree), looseObject(second, tree));
    complete(second);
    rmSync(looseObject(first, tree));
    complete(first);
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
      assert.equal(referenceTree(root, first), next);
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
  const root = mkdtempSync(join(tmpdir(), "tree-hash-concurrent-"));
  try {
    checkedGit(root, "init", "-q");
    writeFileSync(join(root, "file"), "content");
    checkedGit(root, "add", ".");
    const index = userIndex(root);
    const expected = treeHash(root);
    const script = `import { treeHash } from ${JSON.stringify(resolve(import.meta.dirname, "../gate_record.ts"))}; console.log(treeHash(process.argv[1]));`;
    const children = Array.from({ length: 4 }, () =>
      spawn(process.execPath, ["-e", script, root], {
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
    const outputs = await Promise.all(
      children.map(async (child) => {
        let output = "";
        child.stdout.on("data", (data) => {
          output += String(data);
        });
        const [code] = await once(child, "close");
        assert.equal(code, 0);
        return output.trim();
      }),
    );
    assert.deepEqual(outputs, Array(4).fill(expected));
    assert.deepEqual(userIndex(root), index);
    const changed = spawnSync(process.execPath, [
      "-e",
      `require('node:fs').writeFileSync(process.argv[1], 'changed')`,
      join(root, "file"),
    ]);
    assert.equal(changed.status, 0);
    assert.notEqual(treeHash(root), expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(
  "failed Git stages and a corrupt temporary index return null and leave the next call independent",
  { timeout: 30_000 },
  () => {
    withTempRepo((root) => {
      writeFileSync(join(root, "ignored"), "content");
      mkdirSync(join(root, "nested"));
      writeFileSync(join(root, "nested", "file"), "content");
      checkedGit(root, "add", ".");
      writeFileSync(join(root, ".gitignore"), "ignored\n");
      const expected = treeHash(root);
      assert.ok(expected);
      const index = userIndex(root);
      const bin = join(root, ".git", "shim");
      mkdirSync(bin);
      const realGit = spawnSync("/bin/sh", ["-c", "command -v git"], {
        encoding: "utf8",
      }).stdout.trim();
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
      const script = `import {treeHash} from ${JSON.stringify(resolve(import.meta.dirname, "../gate_record.ts"))}; console.log(JSON.stringify(treeHash(process.argv[1])));`;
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
      const unwritten = () =>
        writeFileSync(join(root, "edited"), String(edits++));
      let edits = 0;
      for (const stage of ["ls-files", "add", "update-index", "write-tree"]) {
        unwritten();
        assert.equal(invoke({ FAIL_GIT: stage }), null, stage);
        assert.equal(invoke({}), referenceTree(root), stage + " recovery");
      }
      unwritten();
      assert.equal(invoke({ CORRUPT_INDEX: "1" }), null);
      rmSync(join(root, "edited"));
      assert.equal(invoke({ FAIL_GIT: "read-tree" }), expected);
      assert.equal(invoke({ DROP_ONCE: join(bin, "lost-index") }), null);
      assert.equal(invoke({}), expected);
      assert.equal(invoke({ FAIL_GIT: "write-tree" }), expected);
      const subtree = checkedGit(root, "rev-parse", expected + ":nested");
      const object = join(
        root,
        ".git/objects",
        subtree.slice(0, 2),
        subtree.slice(2),
      );
      rmSync(object);
      assert.equal(invoke({ FAIL_GIT: "write-tree" }), null);
      assert.equal(invoke({}), expected);
      assert.ok(existsSync(object));
    });
  },
);
