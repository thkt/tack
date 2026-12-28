import { realGit } from "../../../../_lib/tests/_real-git.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  createTempDir,
  removeTempDir,
} from "../../../../_lib/sweep-temp-dirs.ts";
import {
  candidates,
  compareObservations,
} from "../../../scripts/verification/compare-tests.ts";
import { correctionScope } from "../../../scripts/verification/verify.ts";

function fixture(
  run: (
    root: string,
    git: (...args: string[]) => string,
    write: (path: string, source: string) => void,
  ) => void,
) {
  const root = createTempDir("compare-candidates-");
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const write = (path: string, source: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), source);
    };
    git("init", "-q");
    git(
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "--allow-empty",
      "-qm",
      "base",
    );
    run(root, git, write);
  } finally {
    removeTempDir(root);
  }
}

test("candidate modules and pair order come only from the requested tree, including unusual paths and shared blobs", () => {
  fixture((root, git, write) => {
    const independent = ["日本語/独立.test.ts", "a space.test.ts"];
    const implementation = [
      "colon:case.test.ts",
      "line\nbreak.test.ts",
      "z.test.tsx",
    ];
    for (const path of [
      "value.ts",
      "日本語/value.ts",
      "other/index.ts",
      "explicit.js",
    ])
      write(path, "export const value = 1;\n");
    write("empty.test.ts", "");
    write(
      independent[0],
      'import "../other"; import "./value"; import "../value.ts"; import "../explicit.js";',
    );
    write(independent[1], 'import "./value"; import "./other";');
    const shared = 'import "./value"; import "./other"; import "./value.ts";';
    const nested = "日本語/copy.test.ts";
    write(nested, shared);
    for (const path of implementation.slice(0, 2)) write(path, shared);
    write(
      implementation[2],
      'import "./explicit.js"; import "./日本語/value"; import "./value";',
    );
    git("add", ".");
    const tree = git("write-tree");
    const expected = [
      ...implementation.slice(0, 2).map((path) => ({
        module: "other/index.ts",
        independent: independent[0],
        implementation: path,
      })),
      {
        module: "日本語/value.ts",
        independent: independent[0],
        implementation: implementation[2],
      },
      {
        module: "日本語/value.ts",
        independent: independent[0],
        implementation: nested,
      },
      ...implementation.map((path) => ({
        module: "value.ts",
        independent: independent[0],
        implementation: path,
      })),
      {
        module: "explicit.js",
        independent: independent[0],
        implementation: implementation[2],
      },
      ...implementation.map((path) => ({
        module: "value.ts",
        independent: independent[1],
        implementation: path,
      })),
      ...implementation.slice(0, 2).map((path) => ({
        module: "other/index.ts",
        independent: independent[1],
        implementation: path,
      })),
    ];
    assert.deepEqual(candidates(root, "HEAD", tree, independent), expected);
    for (const path of [...independent, ...implementation, nested])
      write(path, 'import "./not-in-tree";');
    assert.deepEqual(candidates(root, "HEAD", tree, independent), expected);
  });
});

test("invalid UTF-8 paths cannot collapse into one replacement character and hide a pair", () => {
  fixture((root, git, write) => {
    write("value.ts", "export const value = 1;");
    write("a.test.ts", 'import "./value";');
    git("add", ".");
    const shared = git("rev-parse", ":a.test.ts");
    const empty = execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: root,
      input: "",
      encoding: "utf8",
    }).trim();
    const entry = (oid: string, prefix: number) =>
      Buffer.concat([
        Buffer.from(`100644 ${oid}\t`),
        Buffer.from([prefix]),
        Buffer.from(".test.ts\0"),
      ]);
    execFileSync("git", ["update-index", "-z", "--index-info"], {
      cwd: root,
      input: Buffer.concat([entry(shared, 0xfe), entry(empty, 0xff)]),
    });
    const { result, calls } = intercepted(
      root,
      git("write-tree"),
      ["a.test.ts"],
      "ok",
      true,
    );
    assert.equal(result.comparisons, undefined);
    assert.match(result.skipped, /utf-8/i);
    assert.deepEqual(
      calls.map((args) => args[0]),
      ["diff"],
    );
  });
});

test("a valid UTF-8 replacement character in a test path retains its pair", () => {
  fixture((root, git, write) => {
    write("value.ts", "export const value = 1;");
    for (const path of ["a.test.ts", "\uFFFD.test.ts"])
      write(path, 'import "./value";');
    git("add", ".");
    assert.deepEqual(
      candidates(root, "HEAD", git("write-tree"), ["a.test.ts"]),
      [
        {
          module: "value.ts",
          independent: "a.test.ts",
          implementation: "\uFFFD.test.ts",
        },
      ],
    );
  });
});

test("both three MiB tests retain their shared extensionless import at the end", () => {
  fixture((root, git, write) => {
    write("value.ts", "export const value = 1;");
    const source = "/*" + "あ".repeat(1024 * 1024) + '*/\nimport "./value";\n';
    for (const path of ["independent.test.ts", "implementation.test.ts"])
      write(path, source);
    git("add", ".");
    assert.deepEqual(
      candidates(root, "HEAD", git("write-tree"), ["independent.test.ts"]),
      [
        {
          module: "value.ts",
          independent: "independent.test.ts",
          implementation: "implementation.test.ts",
        },
      ],
    );
  });
});

test("separate changed tests without a shared changed module return no pairs after reading", () => {
  fixture((root, git, write) => {
    write("value.ts", "export const value = 1;");
    write("other.ts", "export const value = 2;");
    write("a.test.ts", 'import "./value";');
    write("b.test.ts", 'import "./other";');
    git("add", ".");
    const { result } = intercepted(
      root,
      git("write-tree"),
      ["a.test.ts"],
      "ok",
      true,
    );
    assert.match(result.skipped, /^No separate changed tests/);
    assert.equal(result.comparisons, undefined);
  });
});

test("large raw diffs still exit normally without any changed tests", () => {
  fixture((root, git) => {
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: root,
      input: "export {};",
      encoding: "utf8",
    }).trim();
    const input = Array.from(
      { length: 12000 },
      (_, i) => `100644 ${blob}\tfile${i}.ts\n`,
    ).join("");
    execFileSync("git", ["update-index", "--index-info"], { cwd: root, input });
    assert.deepEqual(
      candidates(root, "HEAD", git("write-tree"), ["absent.test.ts"]),
      [],
    );
  });
});

function intercepted(
  root: string,
  tree: string,
  paths: string[],
  mode: string,
  compare: boolean | "correction" = false,
) {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(root, "calls");
  writeFileSync(log, "");
  writeFileSync(
    join(bin, "git"),
    `#!${process.execPath}
import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] !== "cat-file") {
  process.stdout.write(execFileSync(${JSON.stringify(realGit)}, args, { maxBuffer: Infinity }));
} else {
  const input = await Bun.stdin.arrayBuffer();
  const output = execFileSync(${JSON.stringify(realGit)}, args, { input: Buffer.from(input), maxBuffer: Infinity });
  const mode = ${JSON.stringify(mode)};
  if (mode === "failure") process.exit(1);
  if (mode === "missing") process.stdout.write("absent missing\\0");
  else if (mode === "identity") process.stdout.write(Buffer.concat([Buffer.from("0".repeat(output.indexOf(32))), output.subarray(output.indexOf(32))]));
  else if (mode === "header") process.stdout.write(output.subarray(0, 10));
  else if (mode === "body") process.stdout.write(output.subarray(0, output.length - 5));
  else if (["record", "middle", "first"].includes(mode)) {
    const endOf = (start) => {
      const header = output.indexOf(0, start);
      const size = Number(output.toString("ascii", start, header).split(" ").at(-1));
      return header + size + 2;
    };
    const first = endOf(0);
    if (mode === "record") process.stdout.write(output.subarray(0, first));
    if (mode === "first") process.stdout.write(output.subarray(first));
    if (mode === "middle") process.stdout.write(Buffer.concat([output.subarray(0, first), output.subarray(endOf(first))]));
  }
  else if (mode === "terminator") process.stdout.write(output.subarray(0, output.length - 1));
  else if (mode === "extra") process.stdout.write(Buffer.concat([output, Buffer.from("extra")]));
  else process.stdout.write(output);
}
`,
    { mode: 0o755 },
  );
  const api = join(
    import.meta.dirname,
    "../../../scripts/verification/compare-tests.ts",
  );
  const script =
    compare === "correction"
      ? `import { correctionScope } from ${JSON.stringify(join(import.meta.dirname, "../../../scripts/verification/verify.ts"))};
console.log(JSON.stringify(correctionScope(${JSON.stringify(root)}, "HEAD", ${JSON.stringify(tree)},new Map(${JSON.stringify(paths)}.map(path=>[path,path+"\\n"])))));`
      : `import { candidates, compareTests } from ${JSON.stringify(api)};
const result = ${compare ? "await compareTests" : "candidates"}(${JSON.stringify(root)}, "HEAD", ${JSON.stringify(tree)}, ${JSON.stringify(paths)});
console.log(JSON.stringify(result));`;
  const output = execFileSync(process.execPath, ["-e", script], {
    encoding: "utf8",
    env: { ...process.env, PATH: bin + ":" + process.env.PATH },
  });
  return {
    result: JSON.parse(output),
    calls: readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]),
  };
}

test("candidate-free changes exit before reading blobs; many candidates use one batch", () => {
  fixture((root, git, write) => {
    write("value.ts", "export const value = 1;");
    write("independent.test.ts", 'import "./value";');
    git("add", ".");
    for (const paths of [["independent.test.ts"], ["absent.test.ts"]]) {
      const { result, calls } = intercepted(
        root,
        git("write-tree"),
        paths,
        "ok",
      );
      assert.deepEqual(result, []);
      assert.deepEqual(
        calls.map((args) => args[0]),
        ["diff"],
      );
      const observed = intercepted(root, git("write-tree"), paths, "ok", true);
      assert.match(observed.result.skipped, /^No separate changed tests/);
    }
    for (let i = 0; i < 40; i++) write(`f${i}.test.ts`, 'import "./value";');
    git("add", "*.test.ts");
    const { result, calls } = intercepted(
      root,
      git("write-tree"),
      ["independent.test.ts"],
      "ok",
    );
    assert.equal(result.length, 40);
    assert.deepEqual(
      calls.map((args) => args[0]),
      ["diff", "cat-file"],
    );
  });
});

for (const mode of [
  "failure",
  "missing",
  "identity",
  "header",
  "body",
  "record",
  "first",
  "middle",
  "terminator",
  "extra",
]) {
  test(`batch ${mode} stays indeterminate rather than assigning another file or reporting no candidates`, () => {
    fixture((root, git, write) => {
      write("value.ts", "export const value = 1;");
      write("a.test.ts", 'import "./value";');
      write("b.test.ts", 'import "./unrelated";');
      write("c.test.ts", 'import "./value";');
      git("add", ".");
      const { result, calls } = intercepted(
        root,
        git("write-tree"),
        ["a.test.ts"],
        mode,
        true,
      );
      assert.deepEqual(
        calls.map((args) => args[0]),
        ["diff", "cat-file"],
      );
      assert.equal(result.comparisons, undefined);
      assert.match(
        result.skipped,
        /Cannot read Git blobs|Invalid Git blob batch/,
      );
    });
  });
}

test("correction scope checks approved changes against Git and rejects deletions, links and directory replacements", () => {
  fixture((root, git, write) => {
    const path = "日本語/line\n:one.test.ts";
    const other = "new file.test.ts";
    write(path, "original\n");
    git("add", ".");
    const before = git("write-tree");
    const approved = new Map([
      [path, "original\n追加\n"],
      [other, "original\n追加\n"],
    ]);
    const scope = () => {
      git("add", "-A");
      return correctionScope(root, before, git("write-tree"), approved);
    };
    write(path, "original\n追加\n");
    write(other, "original\n追加\n");
    git("add", "-A");
    const tree = git("write-tree");
    write(path, "working copy differs\n");
    assert.deepEqual(correctionScope(root, before, tree, approved), {
      kept: [other, path],
      hasOriginal: true,
    });
    const assertInvalidScope = () => {
      const result = scope();
      assert.ok(typeof result === "string");
      assert.match(result, /^Invalid correction scope/);
    };
    assertInvalidScope();
    unlinkSync(join(root, path));
    assertInvalidScope();
    symlinkSync(other, join(root, path));
    assertInvalidScope();
    unlinkSync(join(root, path));
    write(path + "/nested.test.ts", "added\n");
    assertInvalidScope();
  });
});

test("correction scope batches added tests and rejects incomplete batch output", () => {
  fixture((root, git, write) => {
    const paths = Array.from({ length: 10 }, (_, i) => i + ".test.ts");
    for (const path of paths) write(path, path + "\n");
    git("add", ".");
    const tree = git("write-tree");
    const { result, calls } = intercepted(
      root,
      tree,
      paths,
      "ok",
      "correction",
    );
    assert.deepEqual(result, { kept: paths, hasOriginal: false });
    assert.deepEqual(
      calls.map((args) => args[0]),
      ["diff", "cat-file"],
    );
    assert.equal(
      intercepted(root, tree, paths, "body", "correction").result,
      "Cannot inspect correction.",
    );
  });
});

test("multiple pairs without a lockfile retain their skip reasons without cloning", () => {
  fixture((root, git, write) => {
    write("value.ts", "export const value = 1;");
    for (const name of ["a", "b", "c"])
      write(name + ".test.ts", 'import "./value";');
    git("add", ".");
    const { result, calls } = intercepted(
      root,
      git("write-tree"),
      ["a.test.ts"],
      "ok",
      true,
    );
    assert.deepEqual(
      calls.map((args) => args[0]),
      ["diff", "cat-file", "ls-tree"],
    );
    assert.deepEqual(
      result.comparisons.map(
        (pair: { implementation: string }) => pair.implementation,
      ),
      ["b.test.ts", "c.test.ts"],
    );
    for (const pair of result.comparisons)
      assert.match(pair.skipped, /Missing supported lockfile/);
  });
});

const api = join(import.meta.dirname, "../../../../../rein/src/index.ts");
const compare = join(
  import.meta.dirname,
  "../../../scripts/verification/compare-tests.ts",
);
function installWorkspace(
  root: string,
  write: (path: string, source: string) => void,
) {
  write("package.json", '{"name":"example","workspaces":["dep"]}');
  write("dep/package.json", '{"name":"dep","version":"1.0.0"}');
  execFileSync(
    process.execPath,
    ["install", "--lockfile-only", "--ignore-scripts"],
    { cwd: root },
  );
}

test(
  "only confirmed single-test observations are shared within one comparison",
  { timeout: 60000 },
  () => {
    fixture((root, git, write) => {
      installWorkspace(root, write);
      write("value.ts", "export const value = 1;");
      const tests = ["a.test.ts", "b.test.ts", "c.test.ts"];
      for (const path of tests) write(path, 'import "./value";');
      const script = `
import { mock } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareTests } from ${JSON.stringify(compare)};
const calls = [];
mock.module(${JSON.stringify(api)}, () => ({ async verifyMutation({ root, module, key }) {
  if (key) return { verdict: "uncovered", unobserved: "child failed" };
  const { assurance } = JSON.parse(readFileSync(join(root, ".rein.json"), "utf8"));
  const selected = ${JSON.stringify(tests)}.filter(path => !assurance.includes(path)).join(",");
  const first = selected === "a.test.ts" && !calls.includes(selected);
  calls.push(selected);
  const dir = join(root, ".rein-records/mutator/report");
  mkdirSync(dir, { recursive: true });
  const source = readFileSync(join(root, module), "utf8");
  if (process.argv[2] === "drift" && selected === "b.test.ts") writeFileSync(join(root, "package.json"), "{}");
  const state = join(root, "state.tmp");
  const contaminated = existsSync(state);
  writeFileSync(state, "1");
  const child = first && process.argv[2] === "child";
  const status = contaminated || child ? "NoCoverage" : first && process.argv[2] === "unknown" ? "Error" : "Killed";
  const files = { [module]: { source, mutants: [{ id: "one", status }] } };
  writeFileSync(join(dir, "mutation.json"), JSON.stringify({ files }));
  return { survived: [], uncovered: contaminated || child ? [{ key: "one", childProcess: child }] : [] };
} }));
const result = await compareTests(${JSON.stringify(root)}, "HEAD", process.argv[1], ["a.test.ts"]);
console.log(JSON.stringify({ calls, result }));`;
      for (const mode of [
        "confirmed",
        "unknown",
        "child",
        "prepare",
        "collect",
        "drift",
      ]) {
        write(
          ".rein.json",
          JSON.stringify({
            runner: "bun",
            testGlobs: ["*.test.ts"],
            ...(mode === "prepare" && { prepare: ["true"] }),
            ...(mode === "collect" && {
              collect: [
                process.execPath,
                "-e",
                `console.log(JSON.stringify(${JSON.stringify(tests)}))`,
              ],
            }),
          }),
        );
        git("add", ".");
        const { calls, result } = JSON.parse(
          execFileSync(
            process.execPath,
            ["-e", script, git("write-tree"), mode],
            { encoding: "utf8" },
          ),
        );
        assert.deepEqual(calls.slice(0, 2).sort(), ["a.test.ts", "b.test.ts"]);
        const drift = mode === "drift";
        if (!drift) assert.equal(calls[2], "a.test.ts,b.test.ts");
        assert.deepEqual(
          calls.slice(drift ? 2 : 3, -1).sort(),
          mode === "confirmed" ? ["c.test.ts"] : ["a.test.ts", "c.test.ts"],
        );
        assert.equal(calls.at(-1), "a.test.ts,c.test.ts");
        if (drift) {
          assert.match(
            result.comparisons[0].skipped,
            /Implementation changed during verification/,
          );
          assert.equal(
            result.comparisons[1].mutations[0].combined.verdict,
            "killed",
          );
          continue;
        }
        const [first, second] = result.comparisons;
        for (const pair of [first, second]) {
          assert.equal(pair.mutations[0].implementation.verdict, "killed");
          assert.equal(pair.mutations[0].combined.verdict, "killed");
        }
        if (mode === "unknown" || mode === "child") {
          assert.equal(
            first.mutations[0].skipped,
            "Missing or unconfirmed verdict",
          );
          assert.equal(first.mutations[0].independent.verdict, undefined);
        } else assert.equal(first.mutations[0].skipped, undefined);
        assert.equal(second.mutations[0].independent.verdict, "killed");
      }
    });
  },
);

test("mutation order follows first observation and missing verdicts stay unconfirmed", () => {
  const seen = (...ids: string[]) =>
    new Map(
      ids.map((id) => [
        JSON.stringify({ id }),
        { status: "Killed", verdict: "killed" },
      ]),
    );
  const rows = compareObservations(
    seen("b", "a"),
    seen("c", "a", "b"),
    seen("a", "c", "d"),
  );
  assert.deepEqual(
    rows.map((row) => [row.id, !!row.skipped]),
    [
      ["b", true],
      ["a", false],
      ["c", true],
      ["d", true],
    ],
  );
});

test(
  "sharing preserves ordered fault verdicts, interference and missing observations",
  { timeout: 60000 },
  () => {
    fixture((root, git, write) => {
      installWorkspace(root, write);
      const tests = ["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"];
      write("a.test.ts", 'import "./value"; import "./other";');
      write("b.test.ts", 'import "./value";');
      write("c.test.ts", 'import "./value"; import "./other";');
      write("d.test.ts", 'import "./other";');
      write("value.ts", "export const value = 1;");
      write("other.ts", "export const value = 2;");
      const tree = (prepare: boolean) => {
        write(
          ".rein.json",
          JSON.stringify({
            runner: "bun",
            testGlobs: ["*.test.ts"],
            ...(prepare && { prepare: ["true"] }),
          }),
        );
        git("add", ".");
        return git("write-tree");
      };
      const shared = tree(false);
      const control = tree(true);
      write("value.ts", "export const value = 3;");
      write("a.test.ts", 'import "./value"; // changed');
      write("b.test.ts", "");
      const changed = tree(false);
      const script = `
import assert from "node:assert/strict";
import { mock } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareTests } from ${JSON.stringify(compare)};
const tests = ${JSON.stringify(tests)};
mock.module(${JSON.stringify(api)}, () => ({ async verifyMutation({ root, module }) {
  const { assurance } = JSON.parse(readFileSync(join(root, ".rein.json"), "utf8"));
  const selected = tests.filter(path => !assurance.includes(path));
  const both = selected.length === 2;
  const source = readFileSync(join(root, module), "utf8");
  const mutants = [
    { id: "joint", status: both ? "Killed" : "Survived" },
    { id: "interference", status: both ? "Survived" : "Killed" },
    { id: "specific", status: selected.includes("a.test.ts") && source.includes("1") && !process.env.TACK_TEST_FLIP ? "Killed" : "Survived" },
    { id: "missing", status: both && selected.includes("d.test.ts") ? "Error" : "Killed" },
  ];
  const dir = join(root, ".rein-records/mutator/report");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "mutation.json"), JSON.stringify({ files: { [module]: { source, mutants } } }));
  return { survived: mutants.filter(m => m.status === "Survived").map(m => ({ key: m.id })), uncovered: [] };
} }));
const run = async tree => (await compareTests(${JSON.stringify(root)}, "HEAD", tree, tests.slice(0, 2))).comparisons;
delete process.env.TACK_TEST_FLIP;
const result = await run(process.argv[1]);
assert.deepEqual(result, await run(process.argv[2]));
assert.deepEqual(result.map(p => [p.independent, p.module, p.implementation]), [
  ["a.test.ts","value.ts","c.test.ts"],
  ["a.test.ts","other.ts","c.test.ts"],
  ["a.test.ts","other.ts","d.test.ts"],
  ["b.test.ts","value.ts","c.test.ts"],
]);
const verdicts = row => [row.independent.verdict, row.implementation.verdict, row.combined.verdict];
for (const [i, pair] of result.entries()) {
  const [joint, interference, specific, missing] = pair.mutations;
  assert.deepEqual(verdicts(joint), ["survived", "survived", "killed"]);
  assert.deepEqual(verdicts(interference), ["killed", "killed", "survived"]);
  assert.equal(specific.independent.verdict, i === 0 ? "killed" : "survived");
  assert.equal(missing.skipped, pair.implementation === "d.test.ts" ? "Missing or unconfirmed verdict" : undefined);
}
assert.equal((await run(process.argv[3]))[0].mutations[2].independent.verdict, "survived");
process.env.TACK_TEST_FLIP = "1";
assert.equal((await run(process.argv[1]))[0].mutations[2].independent.verdict, "survived");`;
      execFileSync(process.execPath, ["-e", script, shared, control, changed], {
        stdio: "inherit",
      });
    });
  },
);
