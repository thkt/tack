import { realGit } from "../../_lib/tests/fixtures/git.ts";
import { snapshotFixture } from "../../_lib/tests/fixtures/snapshot.ts";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  astGrepCommand,
  introducedMatches,
  type Judgment,
  type Proof,
  reviewProofs,
  runProof,
  junitReport,
} from "../scripts/proof.ts";
import { assertGrandchildEnded, killRecordedProcess } from "./child/fixture.ts";
import { git, isolatedEnv, useLaunchFixture } from "./fixtures/launcher.ts";
import { groupRunning, waitFor } from "./fixtures/process.ts";

useLaunchFixture();

const BUN_MANIFEST = JSON.stringify({
  name: "fixture",
  packageManager: "bun@1.4.5",
});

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

const withRoot = async (
  body: (root: string) => Promise<void>,
): Promise<void> => {
  using directory = mkdtempDisposableSync(join(tmpdir(), "proof-test-"));
  await body(directory.path);
};

const repositories = new Map<string, ReturnType<typeof snapshotFixture>>();

const repoWith = (
  root: string,
  files: Record<string, string>,
  links: Record<string, string> = {},
): { repo: string; commit: string } => {
  const repo = join(root, "repo");
  mkdirSync(repo);
  const key = JSON.stringify([files, links]);
  const restore = repositories.get(key);
  if (restore) restore(repo);
  else {
    git(repo, "init", "-q");
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), content);
    }
    for (const [path, target] of Object.entries(links))
      symlinkSync(target, join(repo, path));
    git(repo, "add", "-A");
    git(repo, "-c", "maintenance.auto=false", "commit", "-q", "-m", "fixture");
    repositories.set(key, snapshotFixture(repo));
  }
  git(repo, "status", "--porcelain");
  return { repo, commit: git(repo, "rev-parse", "HEAD") };
};

const repoStateOf = (repo: string): string[] => [
  readFileSync(join(repo, ".git", "index")).toString("base64"),
  git(
    repo,
    "--no-optional-locks",
    "status",
    "--porcelain",
    "--untracked-files=all",
  ),
  git(repo, "show-ref"),
];

const withProofDir = async <T>(
  place: string,
  values: Record<string, string | undefined>,
  body: () => Promise<T>,
): Promise<T> => {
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

const judgedLeavingNoTrace = async (
  root: string,
  repo: string,
  tree: string,
  proof: Proof,
  values: Record<string, string | undefined> = {},
): Promise<Judgment> => {
  const place = mkdtempSync(join(root, "place-"));
  const before = repoStateOf(repo);
  const judged = await withProofDir(place, values, () =>
    runProof(repo, tree, proof),
  );
  assert.deepEqual(repoStateOf(repo), before);
  assert.deepEqual(readdirSync(place), []);
  return judged;
};

test("JUnit preserves interleaved suites and decodes attributes once", () => {
  const xml = `<testsuites><testsuite>
    <testcase name="first"/>
    <testsuite><testcase name='&#x41; &amp;lt;'><error/></testcase></testsuite>
    <testcase name="last"><skipped/></testcase>
  </testsuite></testsuites>`;
  assert.deepEqual(junitReport(xml).cases, [
    { name: "first", skipped: false, failed: false },
    { name: "A &lt;", error: true, skipped: false, failed: false },
    { name: "last", skipped: true, failed: false },
  ]);
});

test("a truncated JUnit report cannot establish a passing case", () => {
  assert.deepEqual(
    junitReport('<testsuite><testcase name="first"/>').cases,
    [],
  );
});

test("JUnit reads testcase attributes separated by newlines and tabs", () => {
  const xml = `<testsuite><testcase
name="x"
file="x.test.ts"
classname="suite"
assertions="1" />
<testcase
name="(unhandled error)"\tfile="x.test.ts"\tline="3" /></testsuite>`;
  assert.deepEqual(
    junitReport(xml).cases.map((item) => item.name),
    ["x", "(unhandled error)"],
  );
  const report = junitReport(xml, "x.test.ts");
  assert.equal(report.unhandled, false);
  assert.deepEqual(report.cases[0], {
    name: "x",
    suite: "suite",
    assertions: "1",
    skipped: false,
    failed: false,
  });
  assert.equal(report.cases[1]?.name, "(unhandled error)");
});

test("JUnit bounds failure messages and keeps them on the failing case", () => {
  const message = "x".repeat(512);
  const { cases } = junitReport(
    `<testsuite><testcase file="x" name="first"><failure message="${message}overflow"/></testcase><testcase file="x" name="second"/></testsuite>`,
    "x",
  );
  assert.deepEqual(
    cases.map((c) => c.diagnostic),
    [message, undefined],
  );
});

test("JUnit distinguishes logged XML from real test outcomes", () => {
  const xml = `<testsuite><testcase name="pass"><system-out><![CDATA[<failure/><error/><skipped/></testcase><testcase name="fake"/>]]></system-out></testcase>
<testcase name="fail"><!-- <skipped/> --><failure>failed</failure></testcase></testsuite>`;
  assert.deepEqual(junitReport(xml).cases, [
    { name: "pass", skipped: false, failed: false },
    { name: "fail", skipped: false, failed: true },
  ]);
});

test("Bun's unhandled error outside tests is not a testcase, but a test with that name and a source line is", () => {
  const xml = `<testcase name="(unhandled error)" classname="" time="0" file="x.test.ts" assertions="0">
    <failure type="ResolveMessage" message="Cannot find module">error: Cannot find module</failure>
  </testcase>`;
  assert.deepEqual(junitReport(xml), { cases: [], unhandled: true });
  assert.equal(junitReport(xml, "x.test.ts").possibleMissingApi, false);
  assert.equal(
    junitReport(xml.replace("ResolveMessage", "Error"), "x.test.ts")
      .possibleMissingApi,
    false,
  );
  const named = `<testcase name="(unhandled error)" classname="" time="0" file="x.test.ts" line="3" assertions="0">
    <failure type="Error" message="oops">Error: oops</failure>
  </testcase>`;
  assert.deepEqual(junitReport(named), {
    cases: [{ name: "(unhandled error)", skipped: false, failed: true }],
    unhandled: false,
  });
});

for (const [kind, trigger, column] of [
  [
    "rejection",
    'Promise.resolve().then(() => { expect("a").toEqual("b"); });',
    46,
  ],
  ["timer", 'setTimeout(() => { expect("a").toEqual("b"); }, 1);', 34],
] as const) {
  test(`an uncaught assertion in a ${kind} retains the assertion position`, async () => {
    await withRoot(async (root) => {
      const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
      const content = `import {test, expect} from "bun:test";
test("async", async () => {
  ${trigger}
  await new Promise(resolve => setTimeout(resolve, 100));
});`;
      const result = await judgedLeavingNoTrace(root, repo, commit, {
        kind: "test",
        path: "x.test.ts",
        content,
      });
      assert(result.verdict === "fails", result.output);
      assert.deepEqual(
        result.failures?.map(({ line, column }) => [line, column]),
        [[3, column]],
      );
    });
  });
}

for (const expected of [1, 2]) {
  test(`an error outside a test with a ${expected === 1 ? "passing" : "failing"} assertion makes the proof unrunnable`, async () => {
    await withRoot(async (root) => {
      const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
      const content = `import {test, expect} from "bun:test";
test("ordinary", () => expect(1).toBe(${expected}));
Promise.reject(Error("outside"));`;
      const result = await judgedLeavingNoTrace(root, repo, commit, {
        kind: "test",
        path: "x.test.ts",
        content,
      });
      assert.equal(result.verdict, "unrunnable", result.output);
    });
  });
}

test("a test proof whose assertion fails is judged fails, and one whose assertion holds is judged passes", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const failed = await judgedLeavingNoTrace(root, repo, commit, {
      kind: "test",
      path: "proof/one.test.ts",
      content: failingTest,
    });
    assert.equal(failed.verdict, "fails");
    const passed = await judgedLeavingNoTrace(root, repo, commit, {
      kind: "test",
      path: "proof/one.test.ts",
      content: passingTest,
    });
    assert.equal(passed.verdict, "passes");
  });
});

test("a test proof whose path leaves the tree, is absolute, or has no .test. or .spec. in its file name is unrunnable for path before any work directory is made", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const before = repoStateOf(repo);
    for (const path of [
      "../x.test.ts",
      join(root, "x.test.ts"),
      "x.ts",
      "a.test.d/x.ts",
      "a//x.test.ts",
      "x\0.test.ts",
    ]) {
      const judged = await withProofDir(join(root, "no-such-place"), {}, () =>
        runProof(repo, commit, { kind: "test", path, content: passingTest }),
      );
      assert.deepEqual(
        [judged.verdict, judged.verdict === "unrunnable" && judged.reason],
        ["unrunnable", "path"],
        path,
      );
    }
    assert.deepEqual(repoStateOf(repo), before);
  });
});

test("a test proof whose path goes through a symlink in the tree to the repo's worktree is unrunnable for path and writes nothing into the worktree", async () => {
  await withRoot(async (root) => {
    const repo = join(root, "repo");
    const { commit } = repoWith(
      root,
      { "package.json": BUN_MANIFEST },
      { lib: repo },
    );
    const judged = await judgedLeavingNoTrace(root, repo, commit, {
      kind: "test",
      path: "lib/x.test.ts",
      content: passingTest,
    });
    assert.deepEqual(
      [judged.verdict, judged.verdict === "unrunnable" && judged.reason],
      ["unrunnable", "path"],
    );
    assert.equal(existsSync(join(repo, "x.test.ts")), false);
  });
});

test("a passing test proof in a tree whose bun.lock installs nothing from a registry is judged passes", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, {
      "package.json": JSON.stringify({ name: "fixture", workspaces: ["x"] }),
      "x/package.json": JSON.stringify({ name: "x", version: "1.0.0" }),
      "bun.lock": WORKSPACE_LOCK,
    });
    const judged = await judgedLeavingNoTrace(root, repo, commit, {
      kind: "test",
      path: "x.test.ts",
      content: passingTest,
    });
    assert.equal(judged.verdict, "passes", judged.output);
  });
});

const dependencies = { "proof-local": "file:local" };
const npmFiles = {
  ".npmrc": "offline=true\nignore-scripts=false\n",
  "package.json": JSON.stringify({
    name: "fixture",
    dependencies,
    scripts: { postinstall: "exit 1" },
  }),
  "local/package.json": JSON.stringify({
    name: "proof-local",
    version: "1.0.0",
  }),
  "local/index.js": "export const value = 42;",
  "package-lock.json": JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": { name: "fixture", dependencies },
      local: { name: "proof-local", version: "1.0.0" },
      "node_modules/proof-local": { resolved: "local", link: true },
    },
  }),
};

const blockPastTimeout = (root: string) => `
  require("node:fs").writeFileSync(${JSON.stringify(join(root, "blocked"))}, String(process.pid));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
  require("node:fs").writeFileSync(${JSON.stringify(join(root, "expired"))}, "");
`;

const assertBlockedGroupEnded = async (root: string) => {
  const pid = Number(readFileSync(join(root, "blocked"), "utf8"));
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  assert.ok(
    await waitFor(() => !groupRunning(pid), 750),
    `proof group ${pid} outlived timeout`,
  );
  assert.ok(
    !existsSync(join(root, "expired")),
    `proof group ${pid} reached the end of its wait`,
  );
};

for (const [expected, body] of [
  ["passes", "expect(value).toBe(42)"],
  ["fails", "expect(value).toBe(41)"],
  ["timeout", blockPastTimeout],
  ["no-testcase", ""],
] as const) {
  test(
    `npm ci ignores scripts and bun test reports ${expected} with a local dependency`,
    { timeout: 30_000 },
    async () => {
      await withRoot(async (root) => {
        const { repo, commit } = repoWith(root, npmFiles);
        writeFileSync(join(repo, "bun.lock"), "invalid");
        const content = `import { value } from "proof-local";
import { test, expect } from "bun:test";
${body && `test("local", () => { ${typeof body === "string" ? body : body(root)} });`}`;
        const proof: Proof = { kind: "test", path: "x.test.ts", content };
        const env =
          expected === "timeout" ? { LAUNCH_PROOF_TIMEOUT_MS: "1500" } : {};
        const judged = await judgedLeavingNoTrace(
          root,
          repo,
          commit,
          proof,
          env,
        );
        if (body === blockPastTimeout) await assertBlockedGroupEnded(root);
        if (expected === "passes" || expected === "fails")
          assert.equal(judged.verdict, expected, judged.output);
        else
          assert.deepEqual(
            [judged.verdict, judged.verdict === "unrunnable" && judged.reason],
            ["unrunnable", expected],
          );
      });
    },
  );
}

for (const failure of [
  "missing executable",
  "invalid lock",
  "install timeout",
]) {
  test(
    `npm ci stops before bun test on ${failure}`,
    { timeout: 30_000 },
    async () => {
      await withRoot(async (root) => {
        const files = { ...npmFiles };
        const env: Record<string, string> = {};
        if (failure === "invalid lock") files["package-lock.json"] = "{";
        if (failure === "install timeout")
          env.LAUNCH_PROOF_INSTALL_TIMEOUT_MS = "1";
        if (failure === "missing executable") {
          symlinkSync(realGit, join(root, "git"));
          symlinkSync(process.execPath, join(root, "bun"));
          env.PATH = root;
        }
        const { repo, commit } = repoWith(root, files);
        const marker = join(root, "ran");
        const content = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "ran");\n${passingTest}`;
        const judged = await judgedLeavingNoTrace(
          root,
          repo,
          commit,
          { kind: "test", path: "x.test.ts", content },
          env,
        );
        assert.deepEqual(
          [judged.verdict, judged.verdict === "unrunnable" && judged.reason],
          ["unrunnable", "install"],
        );
        assert.equal(existsSync(marker), false);
      });
    },
  );
}

const bunFiles = { "package.json": BUN_MANIFEST };
const missingImport = `import { missing } from "./missing.ts";\nimport { test } from "bun:test";\ntest("uses missing", () => missing());\n`;
const skipped = `import { test } from "bun:test";\ntest.skip("skipped", () => {});\n`;

for (const [label, files, content, expected] of [
  ["missing import", bunFiles, missingImport, "no-testcase"],
  ["only skipped tests", bunFiles, skipped, "no-testcase"],
  [
    "no Bun package manager or lock",
    { "package.json": '{"name":"fixture"}' },
    passingTest,
    "not-bun",
  ],
  [
    "npm without a lock",
    { "package.json": '{"packageManager":"npm@11.0.0"}' },
    passingTest,
    "not-bun",
  ],
  [
    "broken Bun lock alongside a valid npm lock",
    { ...npmFiles, "bun.lock": "garbage{{\n" },
    passingTest,
    "install",
  ],
  [
    "broken lockfile",
    { ...bunFiles, "bun.lock": "garbage{{\n" },
    passingTest,
    "install",
  ],
] as const) {
  test(
    `test proof with ${label} gives ${expected}`,
    { timeout: 30_000 },
    async () => {
      await withRoot(async (root) => {
        const { repo, commit } = repoWith(root, files);
        const proof: Proof = { kind: "test", path: "x.test.ts", content };
        const judged = await judgedLeavingNoTrace(root, repo, commit, proof);
        assert.deepEqual(
          [judged.verdict, judged.verdict === "unrunnable" && judged.reason],
          ["unrunnable", expected],
        );
      });
    },
  );
}

for (const [label, timeout, body] of [
  ["six seconds past Bun's default", undefined, "await Bun.sleep(6000)"],
  ["six seconds with a three-second limit", "3000", "await Bun.sleep(6000)"],
  ["never finishes", "1500", blockPastTimeout],
] as const) {
  test(
    `test proof with ${label} gives ${timeout ? "timeout" : "passes"} and leaves no grandchild`,
    { timeout: 30_000 },
    async () => {
      await withRoot(async (root) => {
        const { repo, commit } = repoWith(root, bunFiles);
        const file = join(root, "grandchild");
        const content = `import { test } from "bun:test";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
test("starts a grandchild", async () => {
  const child = spawn("sleep", ["${body === blockPastTimeout ? "3" : "60"}"], { stdio: "ignore" });
  writeFileSync(${JSON.stringify(file)}, String(child.pid));
  child.unref();
  ${typeof body === "string" ? body : body(root)}
});`;
        try {
          const proof: Proof = { kind: "test", path: "x.test.ts", content };
          const judged = await judgedLeavingNoTrace(root, repo, commit, proof, {
            LAUNCH_PROOF_TIMEOUT_MS: timeout,
          });
          if (timeout)
            assert.deepEqual(
              [
                judged.verdict,
                judged.verdict === "unrunnable" && judged.reason,
              ],
              ["unrunnable", "timeout"],
            );
          else assert.equal(judged.verdict, "passes", judged.output);
          if (body === blockPastTimeout) await assertBlockedGroupEnded(root);
          await assertGrandchildEnded(file);
        } finally {
          killRecordedProcess(file);
        }
      });
    },
  );
}

test("ast-grep prefers an override, then the native executable behind the shim, retaining both fallbacks", () =>
  withRoot((root) =>
    withProofDir(root, { LAUNCH_AST_GREP: undefined }, async () => {
      const bundled = join(root, "ast-grep");
      assert.deepEqual(astGrepCommand(bundled), ["ast-grep"]);
      writeFileSync(bundled, "binary");
      assert.deepEqual(astGrepCommand(bundled), [bundled]);
      writeFileSync(bundled, "#!/usr/bin/env node\n");
      assert.deepEqual(astGrepCommand(bundled), [process.execPath, bundled]);
      const native = join(root, "native");
      writeFileSync(native, "binary");
      writeFileSync(
        join(root, "postinstall.js"),
        `exports.resolveBinaryPath = () => ${JSON.stringify(native)};`,
      );
      assert.deepEqual(astGrepCommand(bundled), [native]);
      const command = astGrepCommand();
      assert.equal(command.length, 1);
      assert.ok(existsSync(command[0]), command[0]);
      process.env.LAUNCH_AST_GREP = "explicit";
      assert.deepEqual(astGrepCommand(bundled), ["explicit"]);
    }),
  ));

test("an ast-grep proof that matches is judged fails with the matches when LAUNCH_AST_GREP is unset and PATH holds neither ast-grep nor node", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "a.ts": "console.log(1)\n" });
    const judged = await judgedLeavingNoTrace(
      root,
      repo,
      commit,
      { kind: "ast-grep", rule: CONSOLE_RULE },
      { LAUNCH_AST_GREP: undefined, PATH: "/usr/bin:/bin" },
    );
    assert.equal(judged.verdict, "fails", judged.output);
    assert.deepEqual("matches" in judged && judged.matches, [
      { file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 },
    ]);
  });
});

test("an ast-grep proof that matches is judged fails with the matches, one that matches nothing passes, and an unreadable rule is unrunnable for rule", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, {
      "a.ts": "console.log(1)\n",
      "b.ts": "const x = 1;\n",
    });
    const matched = await judgedLeavingNoTrace(root, repo, commit, {
      kind: "ast-grep",
      rule: CONSOLE_RULE,
    });
    assert.equal(matched.verdict, "fails", matched.output);
    assert.deepEqual("matches" in matched && matched.matches, [
      { file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 },
    ]);
    const none = await judgedLeavingNoTrace(root, repo, commit, {
      kind: "ast-grep",
      rule: CONSOLE_RULE.replace("console.log", "alert"),
    });
    assert.deepEqual(
      [none.verdict, "matches" in none && none.matches],
      ["passes", []],
    );
    const broken = await judgedLeavingNoTrace(root, repo, commit, {
      kind: "ast-grep",
      rule: "not: [valid\n",
    });
    assert.deepEqual(
      [broken.verdict, broken.verdict === "unrunnable" && broken.reason],
      ["unrunnable", "rule"],
    );
  });
});

test("a valid test proof is unrunnable for expand when LAUNCH_PROOF_DIR names a missing directory", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const judged = await withProofDir(join(root, "no-such-place"), {}, () =>
      runProof(repo, commit, {
        kind: "test",
        path: "x.test.ts",
        content: passingTest,
      }),
    );
    assert.deepEqual(
      [judged.verdict, judged.verdict === "unrunnable" && judged.reason],
      ["unrunnable", "expand"],
    );
  });
});

test("an ast-grep proof on a commit with no files is judged passes with no matches", async () => {
  await withRoot(async (root) => {
    const repo = join(root, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q");
    git(repo, "commit", "-q", "--allow-empty", "-m", "empty");
    const judged = await judgedLeavingNoTrace(
      root,
      repo,
      git(repo, "rev-parse", "HEAD"),
      { kind: "ast-grep", rule: CONSOLE_RULE },
    );
    assert.deepEqual(
      [judged.verdict, "matches" in judged && judged.matches],
      ["passes", []],
      judged.output,
    );
  });
});

test("an ast-grep proof is unrunnable for no-ast-grep when LAUNCH_AST_GREP names a missing file", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "a.ts": "console.log(1)\n" });
    const judged = await judgedLeavingNoTrace(
      root,
      repo,
      commit,
      { kind: "ast-grep", rule: CONSOLE_RULE },
      { LAUNCH_AST_GREP: join(root, "no-such-ast-grep") },
    );
    assert.deepEqual(
      [judged.verdict, judged.verdict === "unrunnable" && judged.reason],
      ["unrunnable", "no-ast-grep"],
    );
  });
});

test("a proof tree cannot redirect the temporary index through a Git option", async () => {
  await withRoot(async (root) => {
    const { repo } = repoWith(root, { "package.json": BUN_MANIFEST });
    const judged = await judgedLeavingNoTrace(
      root,
      repo,
      "--index-output=shadow",
      {
        kind: "test",
        path: "x.test.ts",
        content: passingTest,
      },
    );
    assert.equal(judged.verdict, "unrunnable");
    assert.equal(judged.reason, "expand");
  });
});

test("both kinds of proof are unrunnable for expand when the tree hash is not in the repo", async () => {
  await withRoot(async (root) => {
    const { repo } = repoWith(root, { "package.json": BUN_MANIFEST });
    const missing = "0123456789abcdef0123456789abcdef01234567";
    for (const proof of [
      { kind: "test", path: "x.test.ts", content: passingTest },
      { kind: "ast-grep", rule: CONSOLE_RULE },
    ] as Proof[]) {
      const judged = await judgedLeavingNoTrace(root, repo, missing, proof);
      assert.deepEqual(
        [judged.verdict, judged.verdict === "unrunnable" && judged.reason],
        ["unrunnable", "expand"],
        proof.kind,
      );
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
      const judged = await judgedLeavingNoTrace(root, repo, tree, {
        kind: "ast-grep",
        rule: CONSOLE_RULE,
      });
      assert.equal(judged.verdict, "fails", judged.output);
      return judged.verdict === "fails" ? (judged.matches ?? []) : [];
    };
    const baseMatches = await matchesAt(base);
    assert.deepEqual(introducedMatches(baseMatches, await matchesAt(added)), [
      { file: "b.ts", text: "console.log(1)", line: 1, end_line: 1 },
    ]);
    assert.deepEqual(
      introducedMatches(baseMatches, await matchesAt(shifted)),
      [],
    );
  });
});

test("a file and text pair counted more times in the current list than in the base is returned for the surplus only, whatever lines the matches are on", () => {
  const pair = { file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 };
  const moved = { ...pair, line: 5, end_line: 5 };
  assert.deepEqual(introducedMatches([pair], [moved, moved]), [moved]);
  assert.deepEqual(introducedMatches([pair, pair], [moved, pair]), []);
  assert.deepEqual(introducedMatches([{ ...pair, file: "b.ts" }], [pair]), [
    pair,
  ]);
});

test("an ast-grep match spanning several lines carries its first and last lines counted from 1", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, {
      "a.ts": "const x = 0;\nconsole.log(\n  1,\n);\n",
    });
    const judged = await judgedLeavingNoTrace(root, repo, commit, {
      kind: "ast-grep",
      rule: CONSOLE_RULE,
    });
    assert.deepEqual(
      judged.verdict === "fails" && judged.matches,
      [{ file: "a.ts", text: "console.log(\n  1,\n)", line: 2, end_line: 4 }],
      judged.output,
    );
  });
});

test("a failing and a passing test proof run at the same time on the same repo each return their own verdict", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, { "package.json": BUN_MANIFEST });
    const place = mkdtempSync(join(root, "place-"));
    const before = repoStateOf(repo);
    const verdicts = await withProofDir(place, {}, () =>
      Promise.all([
        runProof(repo, commit, {
          kind: "test",
          path: "x.test.ts",
          content: failingTest,
        }),
        runProof(repo, commit, {
          kind: "test",
          path: "x.test.ts",
          content: passingTest,
        }),
      ]),
    );
    assert.deepEqual(
      verdicts.map((judged) => judged.verdict),
      ["fails", "passes"],
    );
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

test("equal outside messages preserve both source locations in report order", () => {
  const entry = (
    line: number,
  ) => `<testcase name="(unhandled error)" file="x.test.ts">
    <failure type="TypeError" message="undefined">undefined&#10; at x.test.ts:${line}:8</failure>
  </testcase>`;
  const report = junitReport(
    `<testsuite>${entry(3)}${entry(7)}</testsuite>`,
    "x.test.ts",
  );
  assert.deepEqual(report.outsideErrors, [
    { file: "x.test.ts", trace: "undefined\n at x.test.ts:3:8" },
    { file: "x.test.ts", trace: "undefined\n at x.test.ts:7:8" },
  ]);
});

test("review measurements distinguish fault changes and test content and expire after review", async () => {
  await withRoot(async (root) => {
    const { repo, commit } = repoWith(root, {
      "package.json": BUN_MANIFEST,
      "value.ts": "export const value = 1;",
    });
    const log = join(root, "values");
    const proof: Proof = {
      kind: "test",
      path: "value.test.ts",
      content: `
import {test,expect} from "bun:test";
import {value} from "./value";
test("value",()=>{
  require("node:fs").appendFileSync(${JSON.stringify(log)},String(value));
  expect(value).toBe(1);
});`,
    };
    const run = reviewProofs(repo);
    const fault = { path: "value.ts", before: "1", after: "2" };
    const results = await Promise.all([
      run(commit, proof),
      run(commit, proof, fault),
      run(commit, proof, { ...fault, after: "3" }),
      run(commit, {
        ...proof,
        content: proof.content.replace("toBe(1)", "toBe(2)"),
      }),
    ]);
    assert.deepEqual(
      results.map((r) => r.verdict),
      ["passes", "fails", "fails", "fails"],
    );
    assert.equal((await run(commit, proof, { ...fault })).verdict, "fails");
    assert.equal(readFileSync(log, "utf8").split("").sort().join(""), "1123");
    await reviewProofs(repo)(commit, proof);
    assert.equal(readFileSync(log, "utf8").at(4), "1");
  });
});
