import { realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { readJson } from "../../_lib/gate.ts";
import { objectOf, parseArray } from "../../_lib/repository.ts";
import { proofTimeoutMs } from "./launch/state.ts";
import { runInGroup } from "./processes.ts";

type Vitest = { files: Set<string>; command: string[] };

export async function vitestPlan(
  root: string,
  paths: string[],
  checks: string[] | undefined,
  env: NodeJS.ProcessEnv,
): Promise<Vitest | string | undefined> {
  if (!checks?.length || !paths.length) return;
  const scripts = objectOf(
    objectOf(readJson(join(root, "package.json")))?.scripts,
  );
  const commands = checks.map((name) => scripts?.[name]);
  const [command, other] = commands.filter(
    (s): s is string =>
      typeof s === "string" && /(?:^|\s)vitest(?:\s|$)/.test(s),
  );
  if (!command) return;
  if (other) return "Multiple agreed Vitest checks";
  const match = /^(bun --bun )?vitest run(?: --config ([\w./-]+))?$/.exec(
    command,
  );
  if (!match) return "Unsupported Vitest command in agreed checks";
  const cli = [
    ...(match[1] ? ["bun", "--bun"] : []),
    "./node_modules/.bin/vitest",
  ];
  const config = match[2] ? ["--config", match[2]] : [];
  const result = await runInGroup(
    [...cli, "list", ...config, "--filesOnly", "--json"],
    root,
    proofTimeoutMs(),
    { env, keepStdout: true },
  );
  if ("error" in result) return result.error;
  const rows =
    result.code === 0 && !result.timedOut && parseArray(result.stdout);
  if (!rows) return "Cannot list Vitest files: " + result.output.slice(-2000);
  const files = new Set<string>();
  const dir = realpathSync(root);
  for (const row of rows) {
    const file = objectOf(row)?.file;
    if (typeof file !== "string") return "Invalid Vitest file list";
    files.add(relative(dir, file));
  }
  const unknown = paths.find((path) => !files.has(path));
  if (unknown && !commands.includes("bun test"))
    return "No agreed test runner for " + unknown;
  return { files, command: [...cli, "run", ...config] };
}

export function junitCommand(
  plan: Vitest | undefined,
  fallback: "bun" | "npm",
  path: string,
  xml: string,
  timeout?: number,
) {
  const report = "--reporter=junit";
  if (plan?.files.has(path))
    return {
      vitest: true,
      args: [...plan.command, "./" + path, report, "--outputFile=" + xml],
    };
  const options = [
    ...(timeout ? ["--timeout=" + timeout] : []),
    report,
    "--reporter-outfile=" + xml,
  ];
  const prefix = fallback === "npm" ? ["npm", "test", "--"] : ["bun", "test"];
  return {
    vitest: false,
    args: plan
      ? ["bun", "test", ...options, "--", path]
      : [...prefix, "./" + path, ...options],
  };
}
