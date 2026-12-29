import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { before, after, type TestContext } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ChildRun,
  type ChildOutcome,
  endAll,
  eventsOf,
} from "../../scripts/child/session.ts";
import { claudeChild } from "../../scripts/child/claude.ts";
import { codexChild } from "../../scripts/child/codex.ts";
import { agyChild } from "../../scripts/child/agy.ts";
import { writeBunCommand } from "../fixtures/command.ts";
import {
  type Fixture,
  implementRecordOf,
  worktreeOf,
} from "../fixtures/launcher.ts";
import {
  isRunning as isAlive,
  killPids,
  pidsIn,
  spawnLaunch,
  waitFor,
} from "../fixtures/process.ts";

export function checkSessionCleanup() {
  let previous: string | undefined;
  let dir: string;
  before(() => {
    previous = process.env.TMPDIR;
    dir = mkdtempSync(join(tmpdir(), "session-test-"));
    process.env.TMPDIR = dir;
  });
  after(() => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    try {
      assert.deepEqual(
        readdirSync(dir).filter((name) =>
          /^(claude|agy|codex|session|missed-grandchild|launch-codex-schema)-/.test(
            name,
          ),
        ),
        [],
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

export const skipIfPsUnavailable = (context: TestContext): boolean => {
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid="]);
  if (!ps.error && ps.status !== 126 && ps.status !== 127) return false;
  context.skip("cannot run ps -A -o pid=,ppid=,pgid=");
  return true;
};

export const spawnGrandchild = (file: string) => `
const grandchild = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(file)}, String(grandchild.pid));
`;

export { isAlive };

export const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["findings"],
  properties: { findings: { type: "array" } },
};

const providers = {
  agy: agyChild.once,
  codex: codexChild.once,
  claude: claudeChild.once,
};
type Command = keyof typeof providers;

export const withProvider = async <T>(
  command: Command,
  script: string,
  body: (dir: string) => Promise<T>,
): Promise<T> => {
  using temp = mkdtempDisposableSync(join(tmpdir(), `${command}-`));
  const dir = realpathSync(temp.path);
  const before = process.env.PATH;
  try {
    writeBunCommand(dir, command, `const fs = require("node:fs");\n${script}`);
    process.env.PATH = `${dir}:${before}`;
    return await body(dir);
  } finally {
    process.env.PATH = before;
  }
};

export const ndjson = (events: unknown[]): string =>
  events.map((event) => JSON.stringify(event)).join("\n");

export const outcomeOf = (extra: Partial<ChildOutcome>): ChildOutcome => ({
  code: 0,
  stdout: "",
  stderr: "",
  timedOut: false,
  durationMs: 1,
  ...extra,
});

export const childRun = (extra: ChildOverrides): ChildRun => ({
  prompt: "the prompt",
  model: undefined,
  effort: undefined,
  schema: undefined,
  cwd: "/work",
  timeoutMs: 60_000,
  ...extra,
});

type Call = {
  argv: string[];
  stdin: string;
  cwd: string;
  schema: unknown;
  dir: string;
};

export type ChildOverrides = Partial<ChildRun>;
export const callsFor =
  (command: Command) =>
  (extra: ChildOverrides): Promise<Call> =>
    withProvider(
      command,
      `
const argv = process.argv.slice(2);
const cache = argv.find(arg => arg.startsWith("shell_environment_policy.set.BUN_INSTALL_CACHE_DIR="));
if (cache) fs.writeFileSync(JSON.parse(cache.slice(cache.indexOf("=") + 1)) + "/probe", "");
const at = argv.indexOf("--output-schema");
const schema = at < 0 ? null : JSON.parse(fs.readFileSync(argv[at + 1], "utf8"));
fs.writeFileSync("call.json", JSON.stringify({ argv, stdin: fs.readFileSync(0, "utf8"), cwd: process.cwd(), schema }));
`,
      async (dir) => {
        const outcome = await providers[command](
          childRun({ cwd: dir, ...extra }),
        );
        assert.equal(outcome.code, 0, outcome.stderr);
        return {
          ...JSON.parse(readFileSync(join(dir, "call.json"), "utf8")),
          dir,
        };
      },
    );

export const checkSessionId = (
  command: Command,
  first: unknown[],
  later: unknown,
  expected: string,
) =>
  withProvider(
    command,
    `
fs.readFileSync(0, "utf8");
for (const event of ${JSON.stringify(first)}) console.log(JSON.stringify(event));
const until = Date.now() + 10000;
while (!fs.existsSync("seen") && Date.now() < until) Bun.sleepSync(20);
process.stdout.write(${JSON.stringify(ndjson([later, {}]))});
process.exit(fs.existsSync("seen") ? 0 : 7);
`,
    async (dir) => {
      const seen: string[] = [];
      const outcome = await providers[command](
        childRun({
          cwd: dir,
          onSession: (id) => {
            seen.push(id);
            writeFileSync(join(dir, "seen"), "");
          },
        }),
      );
      assert.equal(outcome.code, 0, outcome.stderr);
      assert.deepEqual(seen, [expected]);
      assert.deepEqual(eventsOf(outcome), [...first, later, {}]);
      assert.equal(outcome.sessionError, undefined);
    },
  );

const recordedPid = (file: string): number => {
  const pid = Number(readFileSync(file, "utf8"));
  assert.ok(Number.isInteger(pid) && pid > 1, `invalid pid in ${file}`);
  return pid;
};

export const assertGrandchildEnded = async (file: string) => {
  const pid = recordedPid(file);
  assert.ok(
    await waitFor(() => !isAlive(pid), 5000),
    `grandchild ${pid} still exists`,
  );
};

export const killRecordedProcess = (file: string) => {
  if (existsSync(file)) {
    const pid = recordedPid(file);
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
    return pid;
  }
};

export async function waitForChildExit<T>(
  result: Promise<T>,
  command: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${command} did not exit within 5 seconds`)),
        5000,
      );
    });
    return await Promise.race([result, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function checkImplementationExit(
  f: Fixture,
  provider: "agy" | "codex",
  grandchild: string | undefined,
  expected: { interruptAfter: string } | { writeFailure: RegExp[] },
) {
  const pids = () => pidsIn(f, provider + "-hanging");
  await using launch = spawnLaunch(
    f,
    { action: "implement", worktree: worktreeOf(f), provider },
    {
      cleanup() {
        killPids(pids());
        if (grandchild) killRecordedProcess(grandchild);
      },
    },
  );
  if ("interruptAfter" in expected) {
    const recorded = () =>
      pids().length === 1 &&
      implementRecordOf(f).session_id === expected.interruptAfter;
    assert.ok(
      await waitFor(recorded, 20_000),
      `launch.json holds the session id while ${provider} still runs`,
    );
    assert.equal(
      (await waitForChildExit(launch.stop("SIGTERM"), "launch.ts")).code,
      143,
    );
  } else {
    assert.ok(
      await waitFor(() => pids().length === 1, 20_000),
      `${provider} started and printed its pid`,
    );
  }
  assert.ok(
    await waitFor(() => !pids().some(isAlive), 5_000),
    `${provider} ends within 5 seconds`,
  );
  if (grandchild) await assertGrandchildEnded(grandchild);
  if ("writeFailure" in expected) {
    assert.equal((await waitForChildExit(launch.closed, "launch.ts")).code, 1);
    const out = JSON.parse(launch.output.stdout);
    assert.equal(out.reason, "child-failed");
    for (const pattern of expected.writeFailure)
      assert.match(out.detail, pattern);
  }
}

export const checkSessionStop = async (
  context: TestContext,
  command: Command,
  stop: "timeout" | "endAll",
) => {
  if (skipIfPsUnavailable(context)) return;
  using temp = mkdtempDisposableSync(join(tmpdir(), "session-stop-"));
  const dir = temp.path;
  const file = join(dir, "grandchild");
  const pidFile = join(dir, "pid");
  const before = process.env.PATH;
  try {
    writeBunCommand(
      dir,
      command,
      'require("node:fs").writeFileSync("pid",String(process.pid));' +
        spawnGrandchild(file) +
        "setTimeout(() => {}, 30000);",
    );
    process.env.PATH = `${dir}:${before}`;
    const result = providers[command](
      childRun({ cwd: dir, timeoutMs: stop === "timeout" ? 4000 : 30000 }),
    );
    if (stop === "endAll")
      assert.ok(
        await waitFor(() => existsSync(file), 5000).finally(endAll),
        "grandchild started",
      );
    const outcome = await waitForChildExit(result, command);
    assert.equal(outcome.timedOut, stop === "timeout");
    assert.equal(outcome.code, null);
    await assertGrandchildEnded(file);
  } finally {
    process.env.PATH = before;
    killRecordedProcess(pidFile);
    killRecordedProcess(file);
  }
};
