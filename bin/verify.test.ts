import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const runner = join(import.meta.dirname, "verify.ts");

function check(files: Record<string, string>, success: boolean) {
  const root = mkdtempSync(join(tmpdir(), "home-proofs-"));
  try {
    mkdirSync(join(root, "proofs", "nested"), { recursive: true });
    for (const [name, source] of Object.entries(files))
      writeFileSync(join(root, "proofs", "nested", name), source);
    const result = spawnSync(process.execPath, [runner, root], {
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status === 0, success, result.stdout + result.stderr);
    if (success)
      for (const name of Object.keys(files))
        if (!name.endsWith(".compare.ts"))
          assert(result.stdout.includes(name), name);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const lean =
  "theorem same (x : Nat) : x + 0 = x := rfl\ndef main : IO Unit := IO.println 42";
const compare =
  'import assert from "node:assert/strict";import {readFileSync} from "node:fs";assert.equal(Number(readFileSync(0,"utf8")), 6*7)';
const tla =
  "let n = 0; export function flip() { n = 1 - n; } export const bounded = () => n <= 1;";
const quint =
  "module flip { var n: int action init = n' = 0 action step = n' = 1 - n val inv = n <= 1 }";

void test("各検証器で成立を確認し、反例と実装のずれを検出する", () => {
  check(
    {
      "Same.lean": lean,
      "Same.compare.ts": compare,
      "flip.tla.ts": tla,
      "flip.qnt": quint,
      "no.smt2": "(assert false)(check-sat)",
      "ok.check.ts": "process.exit(0)",
    },
    true,
  );
  check(
    { "Same.lean": lean, "Same.compare.ts": compare.replace("6*7", "6*8") },
    false,
  );
  check({ "Bad.lean": "theorem wrong : False := by sorry" }, false);
  check({ "flip.tla.ts": tla.replace("<= 1", "< 1") }, false);
  check({ "flip.qnt": quint.replace("<= 1", "< 1") }, false);
  check({ "yes.smt2": "(check-sat)" }, false);
  check({ "fail.check.ts": "process.exit(1)" }, false);
  check({ "Missing.compare.ts": compare }, false);
  check({}, false);
});

void test("Home と各プロジェクトの検査を拾い、明示指定時は対象を絞る", () => {
  const home = mkdtempSync(join(tmpdir(), "home-discovery-"));
  try {
    mkdirSync(join(home, "bin"));
    const cli = join(home, "bin", "verify.ts");
    copyFileSync(runner, cli);
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], {
        cwd: home,
        encoding: "utf8",
      });
    assert.equal(run().status, 1);
    for (const path of [".", "repos/a", "repos/b"]) {
      const dir = join(home, path, "proofs");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "scope.check.ts"), "console.log(process.cwd())");
    }
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    for (const path of [".", "repos/a", "repos/b"])
      assert(result.stdout.includes(join(home, path) + "\n"), result.stdout);
    const selected = run("repos/a");
    assert.equal(selected.status, 0);
    assert(!selected.stdout.includes("repos/b"));
    assert.equal(run("repos/missing").status, 1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
