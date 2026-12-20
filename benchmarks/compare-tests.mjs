// Run under tack-verify. Instrument a sibling module so relative imports and Rein's home stay intact.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const untracked = process.argv.includes("--untracked");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
console.log({ tack: git(".", "rev-parse", "HEAD"), rein: git("rein", "rev-parse", "HEAD"), bun: Bun.revision });
const source = resolve("skills/implement/scripts/compare-tests.ts");
let code = readFileSync(source, "utf8");
function insert(anchor, replacement) {
  assert.equal(code.split(anchor).length, 2, anchor);
  code = code.replace(anchor, replacement);
}
insert("const scratch = createTempDir", "const start = performance.now(); const scratch = createTempDir");
insert("return await measure(", 'record("prepare", start); return await measure(');
insert("const singles = reusable ?", "const singles = shared && reusable ?");
insert("const report = await verifyMutation(target);", `
  const start = performance.now();
  const report = await verifyMutation(target);
  record(tests.length === 1 ? "single" : "combined", start);`);
insert("const checked = await verifyMutation({ ...target, key: item.key });", `
  const start = performance.now();
  const checked = await verifyMutation({ ...target, key: item.key });
  record("child", start);`);
code += `
let shared, record;
export function setup(enabled, report) { shared = enabled; record = report; }
`;
const instrumented = source.replace(".ts", `.${process.pid}.ts`);
writeFileSync(instrumented, code, { flag: "wx" });
try {
  const { compareTests, setup } = await import(instrumented);
  for (const [left, right] of untracked ? [[2, 2]] : [[1, 1], [1, 2], [2, 2]]) {
    const root = mkdtempSync(join(tmpdir(), "sharing-"));
    try {
      git(root, "init", "-q");
      for (const file of ["package.json", "bun.lock", ".gitignore"]) copyFileSync(file, join(root, file));
      const write = (name, text) => writeFileSync(join(root, name), text);
      write(".rein.json", JSON.stringify({ runner: "bun", testGlobs: ["*.test.ts"] }));
      git(root, "add", ".");
      git(root, "-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "base");
      write("value.ts", "export const positive = (n: number) => n > 0;\n");
      if (!untracked) write("cli.ts", 'import { positive } from "./value"; console.log(positive(1));');
      const paths = [];
      for (const side of ["a", "b"]) {
        for (let i = 0; i < (side === "a" ? left : right); i++) {
          const name = side + i + ".test.ts";
          if (side === "a") paths.push(name);
          const n = side === "a" ? -i : i + 1;
          if (untracked) {
            write(name, `import { test, expect } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { positive } from "./value";
const state = import.meta.dir + "/state.tmp";
test("check", () => {
  ${name === "a0.test.ts" ? 'writeFileSync(state, "1");' : ""}
  ${side === "b" ? "if (existsSync(state)) " : ""}expect(positive(${n})).toBe(${n > 0});
});`);
            continue;
          }
          const child = name === "b0.test.ts";
          write(name, `import { test, expect } from "bun:test";
import { positive } from "./value";
${child ? 'import { spawnSync } from "node:child_process";' : ""}
test("check", () => {
  expect(positive(${n})).toBe(${n > 0});
  ${child ? 'expect(spawnSync(process.execPath, ["cli.ts"], { encoding: "utf8" }).stdout.trim()).toBe("true");' : ""}
});`);
        }
      }
      git(root, "add", ".");
      const tree = git(root, "write-tree");
      let reference;
      for (const shared of [false, true]) {
        const stats = { prepare: [0, 0], single: [0, 0], combined: [0, 0], child: [0, 0] };
        setup(shared, (phase, start) => {
          stats[phase][0]++;
          stats[phase][1] += performance.now() - start;
        });
        const start = performance.now();
        const result = await compareTests(root, "HEAD", tree, paths);
        console.log(JSON.stringify({ left, right, shared, ms: performance.now() - start, stats, result }));
        assert.equal(result.comparisons?.length, left * right);
        for (const pair of result.comparisons) {
          assert.ok(pair.mutations?.length, pair.skipped);
          assert.ok(pair.mutations.every(row => !row.skipped));
        }
        assert.equal(stats.prepare[0], left * right);
        assert.equal(stats.single[0], shared ? left + right : 2 * left * right);
        assert.equal(stats.combined[0], left * right);
        if (!shared) reference = result;
        else if (!untracked) assert.deepEqual(result, reference);
        else {
          // Reproduce the discrepancy on #273. This is not a correctness oracle.
          const rows = run => run.comparisons.map(pair => {
            const fault = pair.mutations.find(row => row.replacement === "false");
            return [pair.independent, pair.implementation, fault.independent.verdict,
              fault.implementation.verdict, fault.combined.verdict];
          });
          assert.deepEqual(rows(reference), [
            ["a0.test.ts", "b0.test.ts", "survived", "killed", "killed"],
            ["a0.test.ts", "b1.test.ts", "survived", "killed", "killed"],
            ["a1.test.ts", "b0.test.ts", "survived", "uncovered", "survived"],
            ["a1.test.ts", "b1.test.ts", "survived", "uncovered", "survived"],
          ]);
          assert.deepEqual(rows(result), [
            ["a0.test.ts", "b0.test.ts", "survived", "killed", "killed"],
            ["a0.test.ts", "b1.test.ts", "survived", "uncovered", "killed"],
            ["a1.test.ts", "b0.test.ts", "survived", "killed", "survived"],
            ["a1.test.ts", "b1.test.ts", "survived", "uncovered", "survived"],
          ]);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
} finally {
  rmSync(instrumented);
}
