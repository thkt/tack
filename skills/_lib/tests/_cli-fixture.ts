import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface CliRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

interface RunCliOptions {
  cwd?: string;
  env?: Record<string, string>;
}

export function runCli(
  scriptPath: string,
  home: string,
  stdin: string,
  argv: readonly string[] = [],
  options: RunCliOptions = {},
): CliRun {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [scriptPath, ...argv],
    {
      input: stdin,
      encoding: "utf8",
      cwd: options.cwd,
      env: { ...process.env, HOME: home, PATH: "", ...options.env },
    },
  );
  return { status, stdout, stderr };
}

export function withTempHome<T>(fn: (home: string) => T): T {
  using directory = mkdtempDisposableSync(join(tmpdir(), "cli-fixture-test-"));
  return fn(directory.path);
}
