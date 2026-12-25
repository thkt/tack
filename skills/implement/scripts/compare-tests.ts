/// <reference types="node" />
import assert from "node:assert/strict";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readBlobs } from "../../_lib/git-blobs.ts";
import { git } from "../../_lib/gate_record.ts";
import { runnerOf } from "../../_lib/repository.ts";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { treeChanges } from "./tree-changes.ts";
import { testJobs, together } from "./test-pool.ts";
import { isProofPath } from "./proof.ts";

declare const Bun: {
  Transpiler: new (options: { loader: string }) => {
    scanImports(source: string): { path: string }[];
  };
};

const home = join(import.meta.dirname, "../../..");
type Pair = { module: string; independent: string; implementation: string };
type Mutant = {
  id: string;
  status: string;
  location: unknown;
  replacement: string;
  mutatorName: string;
};

interface Observation {
  readonly verdict: string | undefined;
  readonly status: string;
}
type Observations = Map<string, Observation>;
interface MutationResult extends Omit<Mutant, "status"> {
  independent: Observation | undefined;
  implementation: Observation | undefined;
  combined: Observation | undefined;
  skipped?: string;
}
type Measurement =
  | { skipped: string; mutations?: never }
  | { mutations: MutationResult[]; skipped?: never };
interface SkippedPair extends Pair {
  skipped: string;
  mutations?: never;
}
interface MeasuredPair extends Pair {
  mutations: MutationResult[];
  skipped?: never;
}
type Comparison =
  | {
      tree: string;
      comparisons: (MeasuredPair | SkippedPair)[];
      skipped?: never;
    }
  | { tree: string | null; skipped: string; comparisons?: never };
type ComparisonCache = {
  selection?: string;
  singles: Map<string, Observations>;
  assurance: Set<string>;
};

const missingLockfile = "Missing supported lockfile";
const outsideQuality = "Both files must be quality tests";

export function candidates(
  root: string,
  base: string,
  tree: string,
  paths: string[],
) {
  const changed = new Map(
    treeChanges(root, base, tree, "AM").map((change) => [
      change.path,
      change.after!,
    ]),
  );
  if (!paths.some((path) => changed.has(path))) return [];
  const independentPaths = new Set(paths);
  const tests = [...changed.keys()].filter(isProofPath);
  if (tests.every((path) => independentPaths.has(path))) return [];
  const blobs = readBlobs(
    root,
    new Set(tests.map((path) => changed.get(path)!)),
  );
  const imports = new Map<string, Set<string>>();
  const byModule = new Map<string, string[]>();
  const parsers = new Map<string, InstanceType<typeof Bun.Transpiler>>();
  for (const path of tests) {
    const source = blobs.get(changed.get(path)!)!;
    const modules = new Set<string>();
    const parser = parsers.getOrInsertComputed(
      path.endsWith("x") ? "tsx" : "ts",
      (loader) => new Bun.Transpiler({ loader }),
    );
    for (const { path: specifier } of parser.scanImports(source)) {
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) continue;
      const stem = join(dirname(path), specifier);
      const module = [
        stem,
        stem + ".ts",
        stem + ".tsx",
        stem + ".js",
        join(stem, "index.ts"),
      ].find((file) => changed.has(file));
      if (module && !isProofPath(module)) modules.add(module);
    }
    if (independentPaths.has(path)) imports.set(path, modules);
    else
      for (const module of modules)
        byModule.getOrInsertComputed(module, () => []).push(path);
  }
  const pairs: Pair[] = [];
  for (const independent of paths) {
    for (const module of imports.get(independent) ?? []) {
      for (const implementation of byModule.get(module) ?? [])
        pairs.push({ module, independent, implementation });
    }
  }
  return pairs;
}

const execute = promisify(execFile);
async function prepare(root: string, tree: string, dir: string) {
  assert(
    git(["clone", "--quiet", "--local", "--no-checkout", root, dir], root) !==
      null,
    "Cannot copy repository",
  );
  assert(
    git(["read-tree", "--reset", "-u", tree], dir) !== null,
    "Cannot materialize joined tree",
  );
  const runner = runnerOf(dir);
  assert(runner, missingLockfile);
  await execute(runner.file, runner.install, { cwd: dir, timeout: 300000 });
  const { all, quality } = JSON.parse(
    (
      await execute("./bin/rein", ["--repo", dir, "classification", "--json"], {
        cwd: home,
        encoding: "utf8",
      })
    ).stdout,
  );
  const file = join(dir, ".rein.json");
  assert(lstatSync(file).isFile(), "Expected regular Rein configuration");
  const original = readFileSync(file, "utf8");
  const config = JSON.parse(original);
  return {
    dir,
    original,
    all: all as string[],
    quality: quality as string[],
    config,
  };
}

export function compareObservations(
  a: Observations,
  b: Observations,
  both: Observations,
): MutationResult[] {
  const keys = new Set(Iterator.concat(a.keys(), b.keys(), both.keys()));
  return Array.from(keys, (key) => {
    const observations = {
      independent: a.get(key),
      implementation: b.get(key),
      combined: both.get(key),
    };
    const skipped = Object.values(observations).some(
      (result) => !result?.verdict,
    );
    const mutation: Omit<Mutant, "status"> = JSON.parse(key);
    return {
      ...mutation,
      ...observations,
      ...(skipped ? { skipped: "Missing or unconfirmed verdict" } : {}),
    };
  });
}

async function measure(
  root: string,
  tree: string,
  pair: Pair,
  first: Awaited<ReturnType<typeof prepare>>,
  cache?: ComparisonCache,
): Promise<Measurement> {
  const { module, independent, implementation } = pair;
  const { original, all, quality, config } = first;
  const reusable =
    config.runner === "bun" && !config.prepare?.length && !config.collect;
  if (cache && reusable) {
    const selection = JSON.stringify([original, all]);
    if (cache.selection !== selection) {
      cache.selection = selection;
      cache.singles.clear();
      cache.assurance = new Set(config.assurance);
    }
  }
  if (
    !quality.includes(pair.independent) ||
    !quality.includes(pair.implementation)
  )
    return { skipped: outsideQuality };
  const api = join(home, "rein/src/index.ts");
  const {
    verifyMutation,
  }: {
    verifyMutation(
      this: void,
      target: { root: string; module: string },
    ): Promise<
      Record<
        "survived" | "uncovered",
        { key: string; childProcess?: boolean }[]
      >
    >;
    verifyMutation(
      this: void,
      target: { root: string; module: string; key: string },
    ): Promise<{ verdict: string; unobserved?: string }>;
  } = await import(api);
  assert(config.mutation !== false, "Mutation testing disabled");
  const jobs = reusable ? testJobs() : 1;
  const verify = async (dir: string, tests: string[]) => {
    const file = join(dir, ".rein.json");
    const source = readFileSync(join(dir, module), "utf8");
    const unchanged = () =>
      git(["diff", "--quiet", "--no-ext-diff", tree, "--"], dir) === "";
    assert(unchanged(), "Implementation differs from joined tree");
    const selected = JSON.stringify({
      ...config,
      ...(jobs > 1 && tests.length === 1
        ? { bunWorkers: Math.min(config.bunWorkers ?? 4, Math.floor(jobs / 2)) }
        : {}),
      assurance: all.filter((path) => !tests.includes(path)),
    });
    writeFileSync(file, selected);
    const target = { root: dir, module };
    const report = await verifyMutation(target);
    const entry = JSON.parse(
      readFileSync(
        join(dir, ".rein-records/mutator/report/mutation.json"),
        "utf8",
      ),
    ).files[module];
    assert(
      entry?.source === source && entry.mutants.length,
      "Missing mutations or different implementation",
    );
    const results = new Map<string, string>();
    for (const mutant of entry.mutants as Mutant[]) {
      if (mutant.status === "Killed") results.set(mutant.id, "killed");
    }
    for (const verdict of ["survived", "uncovered"] as const) {
      for (const item of report[verdict]) {
        if (!item.childProcess) results.set(item.key, verdict);
        else {
          const checked = await verifyMutation({ ...target, key: item.key });
          if (
            !checked.unobserved &&
            ["killed", "survived", "uncovered"].includes(checked.verdict)
          )
            results.set(item.key, checked.verdict);
        }
      }
    }
    assert.equal(
      readFileSync(file, "utf8"),
      selected,
      "Rein configuration changed",
    );
    writeFileSync(file, original);
    const observations = new Map(
      (entry.mutants as Mutant[]).map(
        ({ id, location, replacement, mutatorName, status }) =>
          [
            JSON.stringify({ id, location, replacement, mutatorName }),
            { verdict: results.get(id), status },
          ] as const,
      ),
    );
    assert(unchanged(), "Implementation changed during verification");
    return observations;
  };
  const single = async (path: string) => {
    const dir = createTempDir("joined-tests-");
    try {
      const next = await prepare(root, tree, dir);
      assert.equal(
        next.original,
        original,
        "Rein configuration differs between measurements",
      );
      assert.deepEqual(
        next.all,
        all,
        "Test selection differs between measurements",
      );
      assert.deepEqual(
        next.quality,
        quality,
        "Quality tests differ between measurements",
      );
      return await verify(dir, [path]);
    } finally {
      removeTempDir(dir);
    }
  };
  const singles = reusable ? cache?.singles : undefined;
  const keyFor = (path: string) => JSON.stringify([module, path]);
  const read = async (path: string) =>
    singles?.get(keyFor(path)) ?? single(path);
  const [a, b] =
    jobs > 1
      ? await together([read(independent), read(implementation)])
      : [await read(independent), await read(implementation)];
  const both = await verify(first.dir, [independent, implementation]);
  const rows = compareObservations(a, b, both);
  if (singles && rows.every((row) => !row.skipped)) {
    singles.set(keyFor(independent), a);
    singles.set(keyFor(implementation), b);
  }
  return { mutations: rows };
}

export async function compareTests(
  root: string,
  base: string,
  tree: string | null,
  paths: string[],
): Promise<Comparison> {
  try {
    assert(tree, "Missing joined tree");
    const pairs = candidates(root, base, tree, paths);
    if (!pairs.length)
      return {
        tree,
        skipped:
          "No separate changed tests directly import the same changed module",
      };
    const cache: ComparisonCache | undefined =
      pairs.length > 1
        ? { singles: new Map(), assurance: new Set() }
        : undefined;
    const missingLock = !runnerOf(root, tree);
    const comparisons = [];
    for (const pair of pairs) {
      const result = missingLock
        ? { skipped: missingLockfile }
        : await comparePair(root, tree, pair, cache);
      comparisons.push({ ...pair, ...result });
    }
    return { tree, comparisons };
  } catch (error) {
    return { tree, skipped: String(error) };
  }
}

async function comparePair(
  root: string,
  tree: string,
  pair: Pair,
  cache?: ComparisonCache,
): Promise<Measurement> {
  if (
    cache?.assurance.has(pair.independent) ||
    cache?.assurance.has(pair.implementation)
  )
    return { skipped: outsideQuality };
  const scratch = createTempDir("joined-tests-");
  try {
    const first = await prepare(root, tree, scratch);
    return await measure(root, tree, pair, first, cache);
  } catch (error) {
    return { skipped: String(error) };
  } finally {
    removeTempDir(scratch);
  }
}

if (import.meta.main) {
  const [base, tree, ...paths] = process.argv.slice(2);
  const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  assert(
    base && tree && oid.test(base) && oid.test(tree) && paths.length,
    "Usage: bun compare-tests.ts <base SHA> <joined tree SHA> <independent test path>...",
  );
  console.log(
    JSON.stringify(await compareTests(process.cwd(), base, tree, paths)),
  );
}
