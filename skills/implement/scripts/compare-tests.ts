/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { git } from "../../_lib/gate_record.ts";
import { runnerOf } from "../../_lib/repository.ts";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { isProofPath } from "./proof.ts";

declare const Bun: { Transpiler: new (options: { loader: string }) => { scanImports(source: string): { path: string }[] } };

const home = join(import.meta.dirname, "../../..");
type Pair = { module: string; independent: string; implementation: string };
type Mutant = { id: string; status: string; location: unknown; replacement: string; mutatorName: string };

function changedObjects(root: string, base: string, tree: string) {
  // Two full object IDs per path can exceed the default buffer even for a short name list.
  const diff = spawnSync("git", ["diff", "--no-renames", "--diff-filter=AM", "--raw", "--no-abbrev", "-z", base, tree], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: Infinity,
  });
  assert(diff.status === 0 && !diff.error, "Cannot list joined changes");
  const records = diff.stdout.split("\0");
  assert(records.pop() === "", "Invalid joined changes");
  const changed = new Map<string, string>();
  for (let i = 0; i < records.length; i += 2) {
    const entry = /^:\d{6} \d{6} [0-9a-f]+ ([0-9a-f]+) [AM]$/.exec(records[i]);
    assert(entry && records[i + 1], "Invalid joined changes");
    changed.set(records[i + 1], entry[1]);
  }
  return changed;
}

export function candidates(root: string, base: string, tree: string, paths: string[]) {
  const changed = changedObjects(root, base, tree);
  const tests = [...changed.keys()].filter(isProofPath);
  const implementations = tests.filter(path => !paths.includes(path));
  if (!implementations.length || !paths.some(path => changed.has(path))) return [];
  // Send only IDs. Paths can contain newlines, and equal blobs resolve imports relative to each path.
  const batch = spawnSync("git", ["cat-file", "--batch"], {
    cwd: root,
    input: tests.map(path => changed.get(path) + "\n").join(""),
    maxBuffer: Infinity,
  });
  assert(batch.status === 0 && !batch.error, "Cannot read joined tests");
  const output = batch.stdout;
  let offset = 0;
  const imports = new Map(tests.map(path => {
    const end = output.indexOf(10, offset);
    assert(end >= offset, "Invalid joined test batch header");
    const header = /^([0-9a-f]+) blob (\d+)$/.exec(output.toString("ascii", offset, end));
    assert(header && header[1] === changed.get(path), "Invalid joined test batch object");
    const size = Number(header[2]);
    const start = end + 1;
    assert(Number.isSafeInteger(size) && size >= 0 && size < output.length - start && output[start + size] === 10,
      "Invalid joined test batch body");
    const source = output.toString("utf8", start, start + size);
    offset = start + size + 1;
    const modules = new Set<string>();
    const parser = new Bun.Transpiler({ loader: path.endsWith("x") ? "tsx" : "ts" });
    for (const { path: specifier } of parser.scanImports(source)) {
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) continue;
      const stem = join(dirname(path), specifier);
      const module = [stem, stem + ".ts", stem + ".tsx", stem + ".js", join(stem, "index.ts")].find(file => changed.has(file));
      if (module && !isProofPath(module)) modules.add(module);
    }
    return [path, modules] as const;
  }));
  assert(offset === output.length, "Invalid joined test batch trailing output");
  const pairs: Pair[] = [];
  for (const independent of paths) {
    for (const module of imports.get(independent) ?? []) {
      for (const implementation of implementations) {
        if (imports.get(implementation)?.has(module)) pairs.push({ module, independent, implementation });
      }
    }
  }
  return pairs;
}

async function measure(root: string, tree: string, pair: Pair, all: string[]) {
  const { module, independent, implementation } = pair;
  const api = join(home, "rein/src/index.ts");
  const { verifyMutation }: {
    verifyMutation(this: void, target: { root: string; module: string }): Promise<Record<"survived" | "uncovered", { key: string; childProcess?: boolean }[]>>;
    verifyMutation(this: void, target: { root: string; module: string; key: string }): Promise<{ verdict: string; unobserved?: string }>;
  } = await import(api);
  const file = join(root, ".rein.json");
  assert(lstatSync(file).isFile(), "Expected regular Rein configuration");
  const original = readFileSync(file, "utf8");
  const config = JSON.parse(original);
  assert(config.mutation !== false, "Mutation testing disabled");
  const source = readFileSync(join(root, module), "utf8");
  const run = async (tests: string[]) => {
    assert.equal(git(["diff", "--name-only", tree], root), "", "Implementation differs from joined tree");
    const selected = JSON.stringify({ ...config, assurance: all.filter(path => !tests.includes(path)) });
    writeFileSync(file, selected);
    const target = { root, module };
    const report = await verifyMutation(target);
    const entry = JSON.parse(readFileSync(join(root, ".rein-records/mutator/report/mutation.json"), "utf8")).files[module];
    assert(entry?.source === source && entry.mutants.length, "Missing mutations or different implementation");
    const results = new Map<string, string>();
    for (const mutant of entry.mutants as Mutant[]) {
      if (mutant.status === "Killed") results.set(mutant.id, "killed");
    }
    for (const verdict of ["survived", "uncovered"] as const) {
      for (const item of report[verdict]) {
        if (!item.childProcess) results.set(item.key, verdict);
        else {
          const checked = await verifyMutation({ ...target, key: item.key });
          if (!checked.unobserved && ["killed", "survived", "uncovered"].includes(checked.verdict)) results.set(item.key, checked.verdict);
        }
      }
    }
    assert.equal(readFileSync(file, "utf8"), selected, "Rein configuration changed");
    writeFileSync(file, original);
    assert.equal(git(["diff", "--name-only", tree], root), "", "Implementation changed during verification");
    return new Map((entry.mutants as Mutant[]).map(({ id, location, replacement, mutatorName, status }) =>
      [JSON.stringify({ id, location, replacement, mutatorName }), { verdict: results.get(id), status }] as const));
  };
  const a = await run([independent]);
  const b = await run([implementation]);
  const both = await run([independent, implementation]);
  return [...new Set([...a.keys(), ...b.keys(), ...both.keys()])].map(key => {
    const observations = { independent: a.get(key), implementation: b.get(key), combined: both.get(key) };
    const skipped = Object.values(observations).some(result => !result?.verdict);
    const mutation: Omit<Mutant, "status"> = JSON.parse(key);
    return { ...mutation, ...observations, ...(skipped ? { skipped: "Missing or unconfirmed verdict" } : {}) };
  });
}

export async function compareTests(root: string, base: string, tree: string | null, paths: string[]) {
  try {
    assert(tree, "Missing joined tree");
    const pairs = candidates(root, base, tree, paths);
    if (!pairs.length) return { tree, skipped: "No separate changed tests directly import the same changed module" };
    const comparisons = [];
    for (const pair of pairs) comparisons.push({ ...pair, ...await comparePair(root, tree, pair) });
    return { tree, comparisons };
  } catch (error) {
    return { tree, skipped: String(error) };
  }
}

async function comparePair(root: string, tree: string, pair: Pair) {
  const scratch = createTempDir("joined-tests-");
  try {
    assert(git(["clone", "--quiet", "--local", "--no-checkout", root, scratch], root) !== null, "Cannot copy repository");
    assert(git(["read-tree", "--reset", "-u", tree], scratch) !== null, "Cannot materialize joined tree");
    const runner = runnerOf(scratch);
    assert(runner, "Missing supported lockfile");
    execFileSync(runner.file, runner.install, { cwd: scratch, timeout: 300000 });
    const { all, quality } = JSON.parse(execFileSync("./bin/rein", ["--repo", scratch, "classification", "--json"], { cwd: home, encoding: "utf8" }));
    if (![pair.independent, pair.implementation].every(path => quality.includes(path))) {
      return { skipped: "Both files must be quality tests" };
    }
    return { mutations: await measure(scratch, tree, pair, all) };
  } catch (error) {
    return { skipped: String(error) };
  } finally {
    removeTempDir(scratch);
  }
}
