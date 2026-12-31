import { testJobs, runFiles } from "../pool.ts";
import { readJson, treeMatches } from "../../../_lib/gate.ts";
import { trackNewDirectory } from "../../../_lib/sweep-temp-dirs.ts";
import { logTailOf, runInGroup } from "../processes.ts";
import { objectOf } from "../../../_lib/repository.ts";
import { proofTimeoutMs } from "../launch/state.ts";
import { comparisonRunner } from "./independent.ts";
import type { StageTiming, Variant } from "../timing.ts";
import { lstatSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  proofEnv,
  junitCommand,
  junitReport,
  type JUnitCase,
} from "../proof.ts";

export type TestResult = {
  path: string;
  cases: JUnitCase[];
  incomplete?: boolean;
  code: number;
};
type Run = TestResult & { output: string };

function testEnvironment(input: NodeJS.ProcessEnv) {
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
    { tail: 6000, env: testEnvironment(process.env) },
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
    archive?: string;
  },
): Promise<Run[] | string> {
  const runner = options.installed ?? comparisonRunner(dir);
  const npm = runner?.file === "npm";
  const { paths, archive = join(dir, ".git") } = options;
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
    const xml = join(archive, "cases-" + index + ".xml");
    const ran = await runInGroup(
      junitCommand(npm ? "npm" : "bun", path, xml),
      dir,
      proofTimeoutMs(),
      { env: testEnvironment(proofEnv()) },
    );
    if ("error" in ran)
      return JSON.stringify({ stage, path, error: logTailOf(ran.error) });
    if (ran.timedOut || ran.code === null) {
      const log = join(archive, "interrupted-" + crypto.randomUUID() + ".log");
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
    return {
      path,
      cases,
      code: ran.code,
      output: ran.output,
      incomplete: unhandled || !cases.length || cases.some((c) => c.error),
    };
  };
  const execute = async (): Promise<Run[] | string> => {
    const jobs = npm ? 1 : testJobs(stage);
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
    return files;
  };
  return paths.length
    ? timing.run(
        stage,
        execute,
        (value) =>
          typeof value !== "string" && value.every((file) => file.code === 0),
      )
    : execute();
}
