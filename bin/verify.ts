import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { cpSync, mkdtempSync, rmSync, existsSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const home = resolve(import.meta.dirname, "..");
const bin = (name: string) => join(home, "node_modules", ".bin", name);

function directories(root: string) {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name))
    .sort();
}

function verify(root: string) {
  const dir = join(root, "proofs");
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  const options = { cwd: root, timeout: 120_000, encoding: "utf8" } as const;
  let count = 0;
  for (const file of files) {
    if (!/\.(lean|smt2|qnt|tla\.ts|check\.ts)$/.test(file)) continue;
    console.log(relative(home, file));
    count++;
    if (file.endsWith(".lean")) {
      const compare = file.replace(/\.lean$/, ".compare.ts");
      const lean = ["+leanprover/lean4:v4.36.0", "-DwarningAsError=true"];
      if (files.includes(compare)) {
        const input = execFileSync("lean", [...lean, "--run", file], options);
        execFileSync(process.execPath, [compare], {
          ...options,
          input,
          stdio: ["pipe", "inherit", "inherit"],
        });
      } else
        execFileSync("lean", [...lean, file], { ...options, stdio: "inherit" });
    } else if (file.endsWith(".smt2")) {
      const output = execFileSync(
        "uvx",
        ["--from", "z3-solver==5.0.0.0", "z3", file],
        options,
      );
      assert.match(
        output.trim(),
        /^unsat(\s+unsat)*$/,
        file + " expected unsat, got " + output,
      );
    } else if (file.endsWith(".qnt")) {
      execFileSync(
        bin("quint"),
        [
          "run",
          file,
          "--backend=typescript",
          "--invariant=inv",
          "--seed=42",
          "--max-samples=1000",
          "--max-steps=20",
        ],
        { ...options, stdio: "inherit" },
      );
    } else if (file.endsWith(".tla.ts")) {
      const temp = mkdtempSync(join(tmpdir(), "home-tla-"));
      try {
        const models = join(temp, "proofs");
        cpSync(dir, models, { recursive: true, verbatimSymlinks: true });
        execFileSync(bin("tla"), [join(models, relative(dir, file))], {
          ...options,
          cwd: temp,
          stdio: "inherit",
        });
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    } else
      execFileSync(process.execPath, [file], { ...options, stdio: "inherit" });
  }
  for (const file of files.filter((name) => name.endsWith(".compare.ts")))
    assert(
      files.includes(file.replace(/\.compare\.ts$/, ".lean")),
      "Missing Lean model for " + file,
    );
  assert(count > 0, "No proofs in " + dir);
}

const repos = join(home, "repos");
const requested = process.argv.slice(2);
const roots = requested.length
  ? requested.map((path) => resolve(path))
  : [home, ...(existsSync(repos) ? directories(repos) : [])].filter((root) =>
      existsSync(join(root, "proofs")),
    );
assert(roots.length > 0, "No proof directories");
for (const root of roots) verify(root);
