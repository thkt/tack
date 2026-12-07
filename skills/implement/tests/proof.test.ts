/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { introducedMatches, type Judgment, type Proof, runProof } from "../scripts/proof.ts";
import { git, isolatedEnv, removeCreatedRootsAfterAll } from "./_launch-fixture.ts";

removeCreatedRootsAfterAll();

const BUN_MANIFEST = JSON.stringify({ name: "fixture", packageManager: "bun@1.4.5" });

const WORKSPACE_LOCK = `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": {
      "name": "fixture",
    },
    "x": {
      "name": "x",
      "version": "1.0.0",
    },
  },
  "packages": {
    "x": ["x@workspace:x"],
  }
}
`;

const CONSOLE_RULE = `id: no-console-log
language: TypeScript
rule:
  pattern: console.log($A)
`;

const passingTest = `import { expect, test } from "bun:test";\ntest("one is one", () => expect(1).toBe(1));\n`;
const failingTest = `import { expect, test } from "bun:test";\ntest("one is two", () => expect(1).toBe(2));\n`;

const grandchildTest = (mark: string, body: string): string =>
  `import { spawn } from "node:child_process";\nimport { test } from "bun:test";\ntest("starts a grandchild", () => {\n  spawn("sh", ["-c", ${JSON.stringify(`sleep 2; touch '${mark}'`)}], { stdio: "ignore" }).unref();\n  ${body}\n});\n`;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const withRoot = async (body: (root: string) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), "proof-test-"));
  try {
    await body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const repoWith = (root: string, files: Record<string, string>, links: Record<string, string> = {}): { repo: string; commit: string } => {
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q");
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  for (const [path, target] of Object.entries(links)) symlinkSync(target, join(repo, path));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "fixture");
  git(repo, "status", "--porcelain");
  return { repo, commit: git(repo, "rev-parse", "HEAD") };
};

const repoStateOf = (repo: string): string[] => [
  readFileSync(join(repo, ".git", "index")).toString("base64"),
  git(repo, "--no-optional-locks", "status", "--porcelain", "--untracked-files=all"),
  git(repo, "show-ref"),
];

const withProofDir = async <T>(place: string, values: Record<string, string | undefined>, body: () => Promise<T>): Promise<T> => {
  const names = ["LAUNCH_PROOF_DIR", ...Object.keys(values)];
  const saved = names.map((name) => process.env[name]);
  process.env.LAUNCH_PROOF_DIR = place;
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await body();
  } finally {
    names.forEach((name, at) => {
      if (saved[at] === undefined) delete process.env[name];
      else process.env[name] = saved[at];
    });
  }
};

const judgedLeavingNoTrace = async (root: string, repo: string, tree: string, proof: Proof, values: Record<string, string | undefined> = {}): Promise<Judgment> => {
  const place = mkdtempSync(join(root, "place-"));
  const before = repoStateOf(repo);
  const judged = await withProofDir(place, values, () => runProof(repo, tree, proof));
  assert.deepEqual(repoStateOf(repo), before);
  assert.deepEqual(readdirSync(place), []);
  return judged;
};

test("a test proof whose assertion fails is judged fails, and one whose assertion holds is judged passes", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const failed = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "proof/one.test.ts", content: failingTest });
    assert.equal(failed.verdict, "fails");
    const passed = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "proof/one.test.ts", content: passingTest });
    assert.equal(passed.verdict, "passes");
  });
});

test("a test proof that imports a module the tree lacks is unrunnable for no-testcase", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const content = `import { missing } from "./missing.ts";\nimport { test } from "bun:test";\ntest("uses missing", () => missing());\n`;
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "x.test.ts", content });
    assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "no-testcase"]);
  });
});

test("a test proof whose path leaves the tree, is absolute, or has no .test. or .spec. in its file name is unrunnable for path before any work directory is made", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const before = repoStateOf(repo);
    for (const path of ["../x.test.ts", join(root, "x.test.ts"), "x.ts", "a.test.d/x.ts", "a//x.test.ts", "x\0.test.ts"]) {
      const judged = await withProofDir(join(root, "no-such-place"), {}, () => runProof(repo, commit, { kind: "test", path, content: passingTest }));
      assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "path"], path);
    }
    assert.deepEqual(repoStateOf(repo), before);
  });
});

test("a test proof whose path goes through a symlink in the tree to the repo's worktree is unrunnable for path and writes nothing into the worktree", async () => {
  await withRoot(async (root) => {
    const repo = join(root, "repo");
    const { commit } = repoWith(root, { "package.json": BUN_MANIFEST }, { lib: repo });
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "lib/x.test.ts", content: passingTest });
    assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "path"]);
    assert.equal(existsSync(join(repo, "x.test.ts")), false);
  });
});

test("a test proof in a tree with neither bun.lock nor a bun packageManager is unrunnable for not-bun", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": JSON.stringify({ name: "fixture" }) });
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "x.test.ts", content: passingTest });
    assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "not-bun"]);
  });
});

test("a passing test proof in a tree whose bun.lock installs nothing from a registry is judged passes", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, {
      "package.json": JSON.stringify({ name: "fixture", workspaces: ["x"] }),
      "x/package.json": JSON.stringify({ name: "x", version: "1.0.0" }),
      "bun.lock": WORKSPACE_LOCK,
    });
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "x.test.ts", content: passingTest });
    assert.equal(judged.verdict, "passes", judged.output);
  });
});

test("a test proof in a tree whose bun.lock is broken is unrunnable for install", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST, "bun.lock": "garbage{{\n" });
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "x.test.ts", content: passingTest });
    assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "install"]);
  });
});

test("a test proof whose only tests are skipped is unrunnable for no-testcase", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const content = `import { test } from "bun:test";\ntest.skip("skipped", () => {});\n`;
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "x.test.ts", content });
    assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "no-testcase"]);
  });
});

test("a test proof that never ends is unrunnable for timeout once LAUNCH_PROOF_TIMEOUT_MS passes", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const content = `import { test } from "bun:test";\ntest("spins", () => { while (true) {} });\n`;
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "x.test.ts", content }, { LAUNCH_PROOF_TIMEOUT_MS: "1500" });
    assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "timeout"]);
  });
});

const sixSecondTest = `import { expect, test } from "bun:test";\ntest("waits six seconds", async () => {\n  await new Promise((resolve) => setTimeout(resolve, 6_000));\n  expect(1).toBe(1);\n});\n`;

test("a test proof that waits six seconds and then holds is judged passes, past bun's five-second default for one test", { timeout: 30_000 }, async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "x.test.ts", content: sixSecondTest });
    assert.equal(judged.verdict, "passes", judged.output);
  });
});

test("a test proof that waits six seconds is unrunnable for timeout when LAUNCH_PROOF_TIMEOUT_MS is 3000", { timeout: 30_000 }, async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "x.test.ts", content: sixSecondTest }, { LAUNCH_PROOF_TIMEOUT_MS: "3000" });
    assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "timeout"]);
  });
});

test("a grandchild that a passing test proof leaves running does not create its mark file after the proof returns passes", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const mark = join(root, "mark");
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "test", path: "x.test.ts", content: grandchildTest(mark, "") });
    assert.equal(judged.verdict, "passes", judged.output);
    await pause(3_000);
    assert.equal(existsSync(mark), false);
  });
});

test("a grandchild that a never-ending test proof starts does not create its mark file after the proof returns unrunnable for timeout", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const mark = join(root, "mark");
    const proof: Proof = { kind: "test", path: "x.test.ts", content: grandchildTest(mark, "while (true) {}") };
    const judged = await judgedLeavingNoTrace(root, repo, commit, proof, { LAUNCH_PROOF_TIMEOUT_MS: "1500" });
    assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "timeout"]);
    await pause(3_000);
    assert.equal(existsSync(mark), false);
  });
});

test("an ast-grep proof that matches is judged fails with the matches when LAUNCH_AST_GREP is unset and PATH holds neither ast-grep nor node", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "a.ts": "console.log(1)\n" });
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "ast-grep", rule: CONSOLE_RULE }, { LAUNCH_AST_GREP: undefined, PATH: "/usr/bin:/bin" });
    assert.equal(judged.verdict, "fails", judged.output);
    assert.deepEqual("matches" in judged && judged.matches, [{ file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 }]);
  });
});

test("an ast-grep proof that matches is judged fails with the matches, one that matches nothing passes, and an unreadable rule is unrunnable for rule", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "a.ts": "console.log(1)\n", "b.ts": "const x = 1;\n" });
    const matched = await judgedLeavingNoTrace(root, repo, commit, { kind: "ast-grep", rule: CONSOLE_RULE });
    assert.equal(matched.verdict, "fails", matched.output);
    assert.deepEqual("matches" in matched && matched.matches, [{ file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 }]);
    const none = await judgedLeavingNoTrace(root, repo, commit, { kind: "ast-grep", rule: CONSOLE_RULE.replace("console.log", "alert") });
    assert.deepEqual([none.verdict, "matches" in none && none.matches], ["passes", []]);
    const broken = await judgedLeavingNoTrace(root, repo, commit, { kind: "ast-grep", rule: "not: [valid\n" });
    assert.deepEqual([broken.verdict, broken.verdict === "unrunnable" && broken.reason], ["unrunnable", "rule"]);
  });
});

test("a valid test proof is unrunnable for expand when LAUNCH_PROOF_DIR names a missing directory", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const judged = await withProofDir(join(root, "no-such-place"), {}, () => runProof(repo, commit, { kind: "test", path: "x.test.ts", content: passingTest }));
    assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "expand"]);
  });
});

test("an ast-grep proof on a commit with no files is judged passes with no matches", async () => {
  await withRoot(async (root) => {
    const repo = join(root, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q");
    git(repo, "commit", "-q", "--allow-empty", "-m", "empty");
    const judged = await judgedLeavingNoTrace(root, repo, git(repo, "rev-parse", "HEAD"), { kind: "ast-grep", rule: CONSOLE_RULE });
    assert.deepEqual([judged.verdict, "matches" in judged && judged.matches], ["passes", []], judged.output);
  });
});

test("an ast-grep proof is unrunnable for no-ast-grep when LAUNCH_AST_GREP names a missing file", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "a.ts": "console.log(1)\n" });
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "ast-grep", rule: CONSOLE_RULE }, { LAUNCH_AST_GREP: join(root, "no-such-ast-grep") });
    assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "no-ast-grep"]);
  });
});

test("both kinds of proof are unrunnable for expand when the tree hash is not in the repo", async () => {
  await withRoot(async (root) => {
    const { repo } = repoWith(root, { "package.json": BUN_MANIFEST });
    const missing = "0123456789abcdef0123456789abcdef01234567";
    for (const proof of [{ kind: "test", path: "x.test.ts", content: passingTest }, { kind: "ast-grep", rule: CONSOLE_RULE }] as Proof[]) {
      const judged = await judgedLeavingNoTrace(root, repo, missing, proof);
      assert.deepEqual([judged.verdict, judged.verdict === "unrunnable" && judged.reason], ["unrunnable", "expand"], proof.kind);
    }
  });
});

test("ast-grep matches present in the current tree beyond those in the base are returned, and lines added above an existing match return nothing", async () => {
  await withRoot(async (root) => {
    const repo = repoWith(root, { "a.ts": "console.log(1)\n" }).repo;
    const base = git(repo, "rev-parse", "HEAD");
    writeFileSync(join(repo, "b.ts"), "console.log(1)\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "add b");
    const added = git(repo, "rev-parse", "HEAD");
    git(repo, "rm", "-q", "b.ts");
    writeFileSync(join(repo, "a.ts"), "const x = 0;\nconsole.log(1)\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "shift a");
    const shifted = git(repo, "rev-parse", "HEAD");
    const matchesAt = async (tree: string) => {
      const judged = await judgedLeavingNoTrace(root, repo, tree, { kind: "ast-grep", rule: CONSOLE_RULE });
      assert.equal(judged.verdict, "fails", judged.output);
      return judged.verdict === "fails" ? (judged.matches ?? []) : [];
    };
    const baseMatches = await matchesAt(base);
    assert.deepEqual(introducedMatches(baseMatches, await matchesAt(added)), [{ file: "b.ts", text: "console.log(1)", line: 1, end_line: 1 }]);
    assert.deepEqual(introducedMatches(baseMatches, await matchesAt(shifted)), []);
  });
});

test("a file and text pair counted more times in the current list than in the base is returned for the surplus only, whatever lines the matches are on", () => {
  const pair = { file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 };
  const moved = { ...pair, line: 5, end_line: 5 };
  assert.deepEqual(introducedMatches([pair], [moved, moved]), [moved]);
  assert.deepEqual(introducedMatches([pair, pair], [moved, pair]), []);
  assert.deepEqual(introducedMatches([{ ...pair, file: "b.ts" }], [pair]), [pair]);
});

test("an ast-grep match spanning several lines carries its first and last lines counted from 1", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "a.ts": "const x = 0;\nconsole.log(\n  1,\n);\n" });
    const judged = await judgedLeavingNoTrace(root, repo, commit, { kind: "ast-grep", rule: CONSOLE_RULE });
    assert.deepEqual(judged.verdict === "fails" && judged.matches, [{ file: "a.ts", text: "console.log(\n  1,\n)", line: 2, end_line: 4 }], judged.output);
  });
});

test("a failing and a passing test proof run at the same time on the same repo each return their own verdict", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const place = mkdtempSync(join(root, "place-"));
    const before = repoStateOf(repo);
    const verdicts = await withProofDir(place, {}, () =>
      Promise.all([
        runProof(repo, commit, { kind: "test", path: "x.test.ts", content: failingTest }),
        runProof(repo, commit, { kind: "test", path: "x.test.ts", content: passingTest }),
      ]),
    );
    assert.deepEqual(verdicts.map((judged) => judged.verdict), ["fails", "passes"]);
    assert.deepEqual(repoStateOf(repo), before);
    assert.deepEqual(readdirSync(place), []);
  });
});

test("the shared launch test environment leaves LAUNCH_PROOF_DIR unset", () => {
  const saved = process.env.LAUNCH_PROOF_DIR;
  delete process.env.LAUNCH_PROOF_DIR;
  try {
    assert.equal(isolatedEnv().LAUNCH_PROOF_DIR, undefined);
  } finally {
    if (saved !== undefined) process.env.LAUNCH_PROOF_DIR = saved;
  }
});
