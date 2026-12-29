import { testJobs, type Slots, runFiles } from "../pool.ts";
import { readJson, treeMatches } from "../../../_lib/gate.ts";
import { trackNewDirectory } from "../../../_lib/sweep-temp-dirs.ts";
import { logTailOf, runInGroup } from "../processes.ts";
import { objectOf } from "../../../_lib/repository.ts";
import { proofTimeoutMs, sha256, writeLaunch } from "../launch/state.ts";
import { comparisonRunner } from "./independent.ts";
import type { StageTiming, Variant } from "../timing.ts";
import {
  lstatSync,
  existsSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  junitCommand,
  junitReport,
  type JUnitCase,
  proofEnv,
} from "../proof.ts";
import { assertionImports } from "./imports.ts";

export interface MeasuredCase extends JUnitCase {
  nodeAssertions?: number;
}

interface AssertionTrace {
  preload: string;
  env: NodeJS.ProcessEnv;
  collect(cases: MeasuredCase[]): string | undefined;
}

const assertionTrace = (
  dir: string,
  path: string,
  xml: string,
): AssertionTrace | string | undefined => {
  const file = realpathSync(join(dir, path));
  const original = readFileSync(file, "utf8");
  if (!original.includes("assert")) return;
  const imports = assertionImports(path, original);
  if (typeof imports === "string") return imports;
  if (!imports.length) return;
  const preload = xml + ".preload.mjs";
  const report = xml + ".assert";
  let source = Buffer.from(original);
  for (const { start, end, name } of imports) {
    const binding = name.endsWith("/strict") ? "strictMode" : "normal";
    const wrapper = xml + "." + binding + ".cjs";
    writeFileSync(
      wrapper,
      "module.exports = require(" +
        JSON.stringify(preload) +
        ")." +
        binding +
        ";",
    );
    source = Buffer.concat([
      source.subarray(0, start),
      Buffer.from(JSON.stringify(wrapper)),
      source.subarray(end),
    ]);
  }
  const loader = path.endsWith("tsx")
    ? "tsx"
    : path.endsWith("jsx")
      ? "jsx"
      : path.endsWith("ts")
        ? "ts"
        : "js";
  writeFileSync(
    preload,
    `import { afterEach, beforeEach } from "bun:test";
import { plugin } from "bun";
import { appendFileSync } from "node:fs";
import plain from "node:assert";
import strict from "node:assert/strict";

let loaded = false;
plugin({ name: "test-assertions", setup(build) {
  build.onLoad({ filter: new RegExp("^" + RegExp.escape(${JSON.stringify(file)}) + "$") }, () => {
    loaded = true;
    return { contents: ${JSON.stringify(source.toString())}, loader: "${loader}" };
  });
} });
const record = value => appendFileSync(${JSON.stringify(report)}, value + "\\n");
let count;
beforeEach(() => {
  if (!loaded || count !== undefined) record("unattributed");
  count = 0;
});
afterEach(() => {
  record(count);
  count = undefined;
});
const counted = fn => function(...args) {
  if (count !== undefined) count++;
  return Reflect.apply(fn, this, args);
};
const instrument = base => Object.assign(counted(base), Object.fromEntries(Object.entries(base).map(([key, value]) =>
  [key, key !== "fail" && typeof value === "function" && /^[a-z]/.test(key) ? counted(value) : value])));
const normal = instrument(plain);
const strictMode = instrument(strict);
normal.strict = strictMode.strict = strictMode;
export { normal, strictMode };
`,
  );
  return {
    preload,
    env: proofEnv(),
    collect(cases: MeasuredCase[]) {
      const executed = cases.filter((item) => !item.skipped);
      const counts = existsSync(report)
        ? readFileSync(report, "utf8").trim().split("\n")
        : [];
      if (
        counts.length !== executed.length ||
        counts.some((value) => !/^\d+$/.test(value))
      )
        return "Cannot attribute node:assert calls: " + path;
      executed.forEach((item, index) => {
        item.nodeAssertions = Number(counts[index]);
      });
    },
  };
};

export type Run = {
  path: string;
  cases: MeasuredCase[];
  incomplete?: boolean;
  code: number;
  output: string;
};

function testEnvironment(input: NodeJS.ProcessEnv = process.env) {
  const {
    LAUNCH_TEST_JOBS: _jobs,
    CODEX_THREAD_ID: _thread,
    CLAUDE_CODE_SESSION_ID: _session,
    SHLVL: _level,
    _: _last,
    ...env
  } = input;
  return env;
}

function passedFile(run: Run) {
  return (
    run.code === 0 &&
    run.cases.length > 0 &&
    run.cases.every((item) => !item.failed && !item.skipped && !item.error)
  );
}

type Measurement = {
  files: Run[];
  digest: string;
  reference: { tree: string; file: string };
};
export type ComparisonRunner = NonNullable<ReturnType<typeof comparisonRunner>>;

export async function installCopy(
  dependencies: DisposableStack,
  dir: string,
  timing: StageTiming,
  stage: Variant,
  runner: ComparisonRunner,
) {
  using finish = timing.start("install", stage);
  const installed = trackNewDirectory(dependencies, join(dir, "node_modules"));
  const install = await runInGroup(
    [runner.file, ...runner.install],
    dir,
    proofTimeoutMs(),
    { tail: 6000, env: testEnvironment() },
  );
  if ("error" in install || install.timedOut || install.code !== 0)
    return JSON.stringify(install);
  installed?.();
  finish("passed");
}

function testTimings(dir: string) {
  const path = join(dir, "test-timings.json");
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return;
  const record = objectOf(readJson(path, null));
  if (record?.version === 1) return objectOf(record.files);
}

export async function measure(
  dir: string,
  tree: string,
  timing: StageTiming,
  stage: Variant,
  options: {
    dependencies: DisposableStack;
    paths: string[];
    installed?: ComparisonRunner | null;
    onPartial?: (passed: Set<string>) => void;
    trace: ReadonlySet<string>;
    jobs?: number | Slots;
  },
): Promise<Measurement | string> {
  const runner = options.installed ?? comparisonRunner(dir);
  const npm = runner?.file === "npm";
  const { paths } = options;
  if (paths.length && runner && !options.installed) {
    const problem = await installCopy(
      options.dependencies,
      dir,
      timing,
      stage,
      runner,
    );
    if (problem) return problem;
    if (!treeMatches(dir, tree)) return "Installation changed the copy.";
  }
  const runFile = async (
    path: string,
    index: number,
  ): Promise<Run | string> => {
    const xml = join(dir, ".git", "cases-" + index + ".xml");
    const counter =
      !npm && options.trace.has(path)
        ? assertionTrace(dir, path, xml)
        : undefined;
    if (typeof counter === "string") return counter;
    const ran = await runInGroup(
      junitCommand(
        npm ? "npm" : "bun",
        path,
        xml,
        counter ? ["--preload", counter.preload] : [],
      ),
      dir,
      proofTimeoutMs(),
      { env: testEnvironment(counter?.env) },
    );
    if ("error" in ran)
      return JSON.stringify({ stage, path, error: logTailOf(ran.error) });
    if (ran.timedOut || ran.code === null) {
      const log = join(
        dir,
        ".git",
        "interrupted-" + crypto.randomUUID() + ".log",
      );
      writeFileSync(log, ran.output, { flag: "wx", mode: 0o600 });
      return JSON.stringify({
        stage,
        path,
        code: ran.code,
        signal: ran.signal,
        timedOut: ran.timedOut,
        tail: logTailOf(ran.output),
        log,
      });
    }
    const { cases, unhandled } = junitReport(
      existsSync(xml) ? readFileSync(xml, "utf8") : "",
      path,
    );
    if (unhandled && cases.length && stage !== "independent")
      return "Unhandled error outside a testcase in " + path;
    const traceError = counter?.collect(cases);
    if (traceError) return traceError;
    return {
      path,
      cases,
      code: ran.code,
      output: ran.output,
      incomplete: unhandled || !cases.length || cases.some((c) => c.error),
    };
  };
  const execute = async (): Promise<Measurement | string> => {
    const jobs = npm ? 1 : (options.jobs ?? testJobs(stage));
    const completed: Run[] = [];
    const files = await runFiles(
      paths,
      jobs,
      runFile,
      completed,
      paths.length > 1 && !npm ? testTimings(dir) : undefined,
    );
    if (paths.length && !treeMatches(dir, tree))
      return "Tests changed the copy.";
    const file = join(dir, ".git", "runs.json");
    const text = writeLaunch(file, completed);
    if (typeof files === "string") {
      options.onPartial?.(
        new Set(completed.filter(passedFile).map((run) => run.path)),
      );
      return files;
    }
    return { files, digest: sha256(text), reference: { tree, file } };
  };
  return paths.length
    ? timing.run(
        stage,
        execute,
        (value) =>
          typeof value !== "string" &&
          value.files.every((file) => file.code === 0),
      )
    : execute();
}
