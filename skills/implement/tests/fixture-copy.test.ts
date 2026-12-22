/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import * as fc from "fast-check";
import { panelContext } from "../scripts/decisions.ts";
import {
  type Fixture,
  assertSucceeded,
  run,
  reused,
  replayStart,
  fixture,
  git,
  implemented,
  implementRecordOf,
  capturing,
  FAKE,
  launchFile,
  launchPathOf,
  publishedOnce,
  stacked,
  withMedia,
  worktreeOf,
  useLaunchFixture,
  writeCommand,
} from "./_launch-fixture.ts";

useLaunchFixture();

const ROOT_PATTERN = new RegExp(
  `${RegExp.escape(realpathSync(tmpdir()))}/launch-[A-Za-z0-9]{6}`,
  "g",
);

function rootsMentionedIn(dir: string): { path: string; root: string }[] {
  const found: { path: string; root: string }[] = [];
  for (const stat of readdirSync(dir, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(stat.parentPath, stat.name);
    const text = stat.isSymbolicLink()
      ? readlinkSync(path) +
        (path.startsWith(`${dir}/bin/`) ? readFileSync(path, "utf8") : "")
      : stat.isFile()
        ? readFileSync(path, "utf8")
        : null;
    for (const match of text?.match(ROOT_PATTERN) ?? [])
      found.push({ path, root: match });
  }
  return found;
}

const isUnder = (path: string, root: string): boolean =>
  path.startsWith(`${root}/`);

const ARRANGEMENTS: [string, () => Fixture][] = [
  ["implemented()", () => implemented()],
  [
    "implemented() with a symlink in the worktree",
    () => implemented("ln -s README.md link.md\n"),
  ],
  ["publishedOnce()", () => publishedOnce()],
  ["stacked()", () => stacked().f],
  ["withMedia()", () => withMedia()],
];

for (const [label, arrange] of ARRANGEMENTS) {
  test(`${label} returns separate copies that keep their own git state and name no other root`, () => {
    const first = arrange();
    const second = arrange();
    const readme = readFileSync(join(worktreeOf(first), "README.md"), "utf8");
    const launch = launchFile(first);
    writeFileSync(
      join(worktreeOf(first), "README.md"),
      "changed in the first copy\n",
    );
    writeFileSync(launchPathOf(first), "{}\n");
    const third = arrange();

    assert.equal(new Set([first.root, second.root, third.root]).size, 3);
    for (const copy of [second, third]) {
      assert.equal(
        readFileSync(join(worktreeOf(copy), "README.md"), "utf8"),
        readme,
      );
      const stored = JSON.parse(launchFile(copy));
      for (const review of stored.reviews ?? []) {
        assert.equal(
          review.empty_seal,
          panelContext(worktreeOf(copy), stored, review),
        );
        review.empty_seal = panelContext(worktreeOf(first), stored, review);
      }
      assert.deepEqual(
        JSON.parse(JSON.stringify(stored).replaceAll(copy.root, first.root)),
        JSON.parse(launch),
      );
    }
    for (const copy of [first, second, third]) {
      const worktree = worktreeOf(copy);
      const dir = git(
        worktree,
        "rev-parse",
        "--path-format=absolute",
        "--git-dir",
      );
      assert.ok(isUnder(dir, copy.root));
      assert.equal(launchPathOf(copy), join(dir, "agent-gate", "launch.json"));
      assert.ok(
        isUnder(
          git(
            worktree,
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
          ),
          copy.root,
        ),
      );
      assert.ok(
        isUnder(git(copy.repo, "remote", "get-url", "origin"), copy.root),
      );
      const foreign = rootsMentionedIn(copy.root).filter(
        ({ root }) => root !== copy.root,
      );
      assert.deepEqual(foreign, [], `${copy.root} names other roots`);
      if (label.includes("symlink"))
        assert.equal(readlinkSync(join(worktree, "link.md")), "README.md");
    }
  });
}

test("implementation is shared across copies even with distinct capture commands", () => {
  const first = capturing("exit 1");
  const second = capturing("exit 2");
  for (const [a, b] of [
    [implemented(), implemented()],
    [first, second],
  ]) {
    const { at } = implementRecordOf(a);
    assert.equal(typeof at, "string");
    assert.equal(implementRecordOf(b).at, at);
  }
  assert.ok(readFileSync(join(first.bin, FAKE), "utf8").endsWith("exit 1"));
  assert.ok(readFileSync(join(second.bin, FAKE), "utf8").endsWith("exit 2"));
});

test("fixture() called twice writes the same fake git and fake gh scripts", () => {
  const first = fixture();
  const second = fixture();
  assert.notEqual(first.root, second.root);
  for (const name of ["remote/git", "gh"]) {
    assert.equal(
      readFileSync(join(second.bin, name), "utf8"),
      readFileSync(join(first.bin, name), "utf8"),
      `bin/${name}`,
    );
  }
});

test("resume uses the fake remote only for remote -v", () => {
  const f = fixture();
  const plan = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  const shim = join(f.bin, "remote", "git");
  const script = readFileSync(shim, "utf8");
  writeCommand(
    shim,
    script.replace(
      "#!/bin/sh",
      `#!/bin/sh
[ "$3 $4" = "remote -v" ] || exit 1`,
    ),
  );
  const result = assertSucceeded(
    run(f, [...(plan.next as { args: string[] }).args, "--capture"]),
  );
  assert.equal(typeof result.capture_script, "string");
});

test("a command that names its root is rewritten in every copy", () => {
  const arrange = reused("rooted-command", () => {
    const f = fixture();
    writeCommand(join(f.bin, "where"), `#!/bin/sh\necho '${f.logs}'\n`);
    return f;
  });
  for (const f of [arrange(), arrange()])
    assert.equal(
      execFileSync(join(f.bin, "where"), { encoding: "utf8" }),
      f.logs + "\n",
    );
});

test("a copy replaces every root and preserves arbitrary bytes between roots", async () => {
  const chunks = await fc.sample(fc.uint8Array({ maxLength: 256 }), {
    seed: 42,
    numRuns: 1000,
  });
  const render = (root: string) =>
    Buffer.concat(chunks.flatMap((chunk) => [chunk, Buffer.from(root)]));
  const arrange = reused("binary", () => {
    const f = fixture();
    writeFileSync(join(f.logs, "binary"), render(f.root));
    return f;
  });
  for (const f of [arrange(), arrange()])
    assert.deepEqual(readFileSync(join(f.logs, "binary")), render(f.root));
});

test("replaying start restores the same repository and isolates plan and file changes", () => {
  const prepare = () => replayStart(["fixture-copy"], fixture);
  const first = prepare();
  const args = (first.plan.next as { args: string[] }).args;
  const expected = [...args];
  const path = join(first.repo, "README.md");
  const original = readFileSync(path, "utf8");
  args.length = 0;
  writeFileSync(path, "changed");
  const second = prepare();
  assert.equal(second.repo, first.repo);
  assert.deepEqual((second.plan.next as { args: string[] }).args, expected);
  assert.equal(readFileSync(path, "utf8"), original);
});
