import { junitCommand, vitestPlan } from "../runner.ts";
import { testJobs, runFiles } from "../pool.ts";
import { readJson, treeMatches } from "../../../_lib/gate.ts";
import { trackNewDirectory } from "../../../_lib/sweep-temp-dirs.ts";
import { logTailOf, runInGroup } from "../processes.ts";
import { objectOf, runnerOf } from "../../../_lib/repository.ts";
import { proofTimeoutMs } from "../launch/state.ts";
import type { StageTiming, Variant } from "../timing.ts";
import { lstatSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { proofEnv, junitReport, type JUnitCase } from "../proof.ts";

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

async function installCopy(
  dependencies: DisposableStack,
  dir: string,
  timing: StageTiming,
  stage: Variant,
  runner: NonNullable<ReturnType<typeof runnerOf>>,
) {
  using finish = timing.start("install", stage);
  const installed = trackNewDirectory(dependencies, join(dir, "node_modules"));
  const command = [runner.file, ...runner.install, "--prefer-offline"];
  if (runner.file === "bun" && process.platform !== "darwin")
    command.push("--backend=copyfile");
  const install = await runInGroup(command, dir, proofTimeoutMs(), {
    tail: 6000,
    env: testEnvironment(process.env),
  });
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
    install?: DisposableStack;
    paths: string[];
    archive?: string;
    checks?: string[];
  },
): Promise<Run[] | string> {
  const runner = runnerOf(dir);
  const fallback = runner?.file === "npm" ? "npm" : "bun";
  const { paths, archive = join(dir, ".git") } = options;
  if (paths.length && runner && options.install) {
    const problem = await installCopy(
      options.install,
      dir,
      timing,
      stage,
      runner,
    );
    if (problem) return problem;
    if (!treeMatches(dir, tree)) return "Installation changed the copy.";
  }
  const env = testEnvironment(proofEnv());
  const plan = await vitestPlan(dir, paths, options.checks, env);
  if (typeof plan === "string") return plan;
  const runFile = async (
    path: string,
    index: number,
  ): Promise<Run | string> => {
    const xml = join(archive, "cases-" + index + ".xml");
    const { args, vitest } = junitCommand(plan, fallback, path, xml);
    const ran = await runInGroup(args, dir, proofTimeoutMs(), { env });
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
      vitest,
    );
    if (plan && (!cases.length || unhandled))
      return "No matching test results: " + path + "\n" + logTailOf(ran.output);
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
    const jobs = fallback === "npm" ? 1 : testJobs(stage);
    const completed: Run[] = [];
    const files = await runFiles(
      paths,
      jobs,
      runFile,
      completed,
      paths.length > 1 && fallback !== "npm" ? testTimings(dir) : undefined,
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
