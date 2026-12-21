/// <reference types="node" />
import { spawnSync } from "node:child_process";
import {
  bunInterpreter,
  waitFor,
  useLaunchFixture,
} from "./_launch-fixture.ts";
import {
  childRun,
  checkSessionCleanup,
  checkSessionStop,
  cleanGrandchild,
  isAlive,
  spawnGrandchild,
} from "./_session-fixture.ts";
import { test } from "node:test";
import * as fc from "fast-check";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  claudeArgv,
  endAll,
  runClaudeOnce,
  sessionGroups,
} from "../scripts/claude-child.ts";
import type { ChildRun } from "../scripts/claude-child.ts";
import { errorMessage } from "../scripts/launch-state.ts";

checkSessionCleanup();

test("error messages preserve thrown text and null as well as Error messages", () => {
  assert.equal(errorMessage(new Error("disk full")), "disk full");
  assert.equal(errorMessage("read failed"), "read failed");
  assert.equal(errorMessage(null), "null");
  assert.equal(errorMessage({ message: "disk full" }), "disk full");
});

useLaunchFixture();

const argvOf = (extra: Partial<ChildRun>): string[] =>
  claudeArgv(childRun(extra), {});

test("claudeArgv puts --fork-session right after --resume <id> when fork and resume are passed, and leaves it out when fork comes without resume", () => {
  const forked = argvOf({ resume: "s-7", fork: true });
  const at = forked.indexOf("--resume");
  assert.deepEqual(forked.slice(at, at + 3), [
    "--resume",
    "s-7",
    "--fork-session",
  ]);
  assert.ok(!argvOf({ fork: true }).includes("--fork-session"));
  assert.ok(!argvOf({ resume: "s-7" }).includes("--fork-session"));
});

test("claudeArgv passes --session-id with the sessionId value when it is given, and no --session-id when it is not", () => {
  const given = argvOf({ sessionId: "0b5c1f3e-2a4d-4e6f-8a9b-1c2d3e4f5a6b" });
  const at = given.indexOf("--session-id");
  assert.deepEqual(given.slice(at, at + 2), [
    "--session-id",
    "0b5c1f3e-2a4d-4e6f-8a9b-1c2d3e4f5a6b",
  ]);
  assert.ok(!argvOf({}).includes("--session-id"));
});

test("claudeArgv uses tools as the --allowedTools value when it is passed", () => {
  const argv = argvOf({ tools: "Read,Glob,Grep,LS" });
  assert.equal(argv[argv.indexOf("--allowedTools") + 1], "Read,Glob,Grep,LS");
});

test("Claude can read the assigned evaluation directory", () => {
  const argv = argvOf({ schema: {}, evidenceDir: "/evidence for self" });
  assert.equal(argv[argv.indexOf("--add-dir") + 1], "/evidence for self");
  assert.ok(!argvOf({ schema: {} }).includes("--add-dir"));
});

test("claudeArgv with everyTurn true passes --output-format stream-json --verbose where json was, and keeps every other argument in its order", () => {
  const plain = argvOf({ resume: "s-7", sessionId: "s-8" });
  const every = argvOf({ resume: "s-7", sessionId: "s-8", everyTurn: true });
  const at = plain.indexOf("--output-format");
  assert.deepEqual(plain.slice(at, at + 2), ["--output-format", "json"]);
  assert.deepEqual(every, [
    ...plain.slice(0, at),
    "--output-format",
    "stream-json",
    "--verbose",
    ...plain.slice(at + 2),
  ]);
});

test("claudeArgv with everyTurn false passes the same arguments as without everyTurn", () => {
  assert.deepEqual(argvOf({ everyTurn: false }), argvOf({}));
});

test("runClaudeOnce calls onStart once with the pid of the child it started, which is the pid the child reports for itself", async () => {
  const started: number[] = [];
  const { outcome, pid } = await runWithSettings(undefined, {
    onStart: (child) => started.push(child),
  });
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.deepEqual(started, [pid]);
});

const withPath = async <T>(
  path: string,
  body: () => Promise<T>,
): Promise<T> => {
  const before = {
    PATH: process.env.PATH,
    settings: process.env.CLAUDE_RUN_SETTINGS,
  };
  process.env.PATH = path;
  try {
    return await body();
  } finally {
    process.env.PATH = before.PATH;
    if (before.settings === undefined) delete process.env.CLAUDE_RUN_SETTINGS;
    else process.env.CLAUDE_RUN_SETTINGS = before.settings;
  }
};

const hangingClaude = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "claude-child-hang-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "claude"),
    `#!${bunInterpreter}\nsetTimeout(() => {}, 60_000);\n`,
    { mode: 0o755 },
  );
  return bin;
};

test("runClaudeOnce starts claude with -p, the model, the output format, the tools, the denied tools, the effort, the schema, and one --settings last, with sandbox.enabled true even when CLAUDE_RUN_SETTINGS disables the sandbox, and the prompt on stdin in cwd", async () => {
  const schema = { type: "object", properties: { status: { type: "string" } } };
  const call = await runWithSettings('{"sandbox":{"enabled":false}}', {
    prompt: "implement 本文",
    effort: "high",
    schema,
  });
  assert.equal(call.outcome.code, 0, call.outcome.stderr);
  assert.ok(call.argv);
  assert.deepEqual(call.argv.slice(0, -1), [
    "-p",
    "--model",
    "opus",
    "--output-format",
    "json",
    "--allowedTools",
    "Read,Write,Edit,MultiEdit,Glob,Grep,LS",
    "--disallowedTools",
    "Agent,Workflow",
    "--effort",
    "high",
    "--json-schema",
    JSON.stringify(schema),
    "--settings",
  ]);
  assert.equal(
    call.argv.filter((arg: string) => arg === "--settings").length,
    1,
  );
  assert.equal(JSON.parse(call.argv.at(-1)!).sandbox.enabled, true);
  assert.equal(call.stdin, "implement 本文");
  assert.equal(call.cwd, call.expectedCwd);
});

test("runClaudeOnce with no claude on PATH returns code -1, an stderr naming ENOENT, and timedOut false", async () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-child-none-"));
  try {
    const outcome = await withPath("/nonexistent", () =>
      runClaudeOnce({
        prompt: "p",
        model: "opus",
        effort: undefined,
        schema: undefined,
        cwd: dir,
        timeoutMs: 60_000,
      }),
    );
    assert.equal(outcome.code, -1);
    assert.match(outcome.stderr, /ENOENT/);
    assert.equal(outcome.timedOut, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const timedOut of [true, false]) {
  test(`${timedOut ? "timeout" : "endAll"} ends a running claude with code null and timedOut ${timedOut}`, async () => {
    const bin = hangingClaude();
    try {
      const outcome = await withPath(`${bin}:${process.env.PATH}`, () =>
        runClaudeOnce({
          prompt: "p",
          model: "opus",
          effort: undefined,
          schema: undefined,
          cwd: bin,
          timeoutMs: timedOut ? 1000 : 60_000,
          onStart: timedOut
            ? undefined
            : () => {
                setTimeout(endAll, 500);
              },
        }),
      );
      assert.equal(outcome.code, null);
      assert.equal(outcome.timedOut, timedOut);
    } finally {
      rmSync(dirname(bin), { recursive: true, force: true });
    }
  });
}

const SANDBOX_TABLE = {
  enabled: true,
  failIfUnavailable: true,
  allowUnsandboxedCommands: false,
};
const GITHUB_HOSTS = ["github.com", "api.github.com", "*.github.com"];

const runWithSettings = async (
  settings?: string,
  extra: Partial<ChildRun> = {},
  file?: string,
) => {
  const dir = mkdtempSync(join(tmpdir(), "claude-child-settings-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const called = join(dir, "called");
  writeFileSync(
    join(bin, "claude"),
    `#!${bunInterpreter}
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(called)}, JSON.stringify({
  argv: process.argv.slice(2), stdin: fs.readFileSync(0, "utf8"), cwd: process.cwd(), pid: process.pid,
}));
`,
    { mode: 0o755 },
  );
  try {
    if (file && settings) writeFileSync(join(dir, settings), file);
    const outcome = await withPath(`${bin}:${process.env.PATH}`, () => {
      if (settings === undefined) delete process.env.CLAUDE_RUN_SETTINGS;
      else process.env.CLAUDE_RUN_SETTINGS = settings;
      return runClaudeOnce({
        prompt: "p",
        model: "opus",
        effort: undefined,
        schema: undefined,
        cwd: dir,
        timeoutMs: 60_000,
        ...extra,
      });
    });
    const call: {
      argv?: string[];
      stdin?: string;
      cwd?: string;
      pid?: number;
    } = existsSync(called) ? JSON.parse(readFileSync(called, "utf8")) : {};
    return { outcome, ...call, expectedCwd: realpathSync(dir) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

interface PassedSettings {
  env?: Record<string, string>;
  sandbox: {
    [key: string]: unknown;
    network: {
      strictAllowlist: boolean;
      deniedDomains: string[];
      allowedDomains?: string[];
    };
  };
}

const passedSettingsOf = async (
  settings: string | undefined,
  file?: string,
): Promise<PassedSettings> => {
  const { outcome, argv } = await runWithSettings(settings, {}, file);
  assert.equal(outcome.code, 0, outcome.stderr);
  assert.ok(argv, "claude was not started");
  assert.equal(argv[argv.length - 2], "--settings");
  return JSON.parse(argv.at(-1)!);
};

const assertSandboxTable = (passed: PassedSettings): void => {
  for (const [key, value] of Object.entries(SANDBOX_TABLE))
    assert.equal(passed.sandbox[key], value, `sandbox.${key}`);
  assert.equal(
    passed.sandbox.network.strictAllowlist,
    true,
    "sandbox.network.strictAllowlist",
  );
  for (const host of GITHUB_HOSTS)
    assert.ok(
      passed.sandbox.network.deniedDomains.includes(host),
      `deniedDomains lacks ${host}`,
    );
};

test("runClaudeOnce without CLAUDE_RUN_SETTINGS passes --settings with the sandbox enabled, failIfUnavailable, no unsandboxed commands, strictAllowlist, and the three GitHub hosts denied", async () => {
  assertSandboxTable(await passedSettingsOf(undefined));
});

test("runClaudeOnce keeps the sandbox values when CLAUDE_RUN_SETTINGS sets each of them to the opposite value", async () => {
  const opposite = {
    sandbox: {
      enabled: false,
      failIfUnavailable: false,
      allowUnsandboxedCommands: true,
      network: { strictAllowlist: false, deniedDomains: [] },
    },
  };
  assertSandboxTable(await passedSettingsOf(JSON.stringify(opposite)));
});

test("runClaudeOnce keeps the other keys and the deniedDomains entries of CLAUDE_RUN_SETTINGS in the JSON it passes with --settings", async () => {
  const given = {
    env: { FOO: "bar" },
    sandbox: {
      excludedCommands: ["docker"],
      network: {
        allowedDomains: ["example.com"],
        deniedDomains: ["evil.example", null, "github.com", "evil.example", 42],
      },
    },
  };
  const passed = await passedSettingsOf(JSON.stringify(given));
  assert.deepEqual(passed.env, { FOO: "bar" });
  assert.deepEqual(passed.sandbox.excludedCommands, ["docker"]);
  assert.deepEqual(passed.sandbox.network.allowedDomains, ["example.com"]);
  assert.deepEqual(passed.sandbox.network.deniedDomains, [
    "evil.example",
    "github.com",
    "api.github.com",
    "*.github.com",
  ]);
  assertSandboxTable(passed);
});

test("runClaudeOnce reads CLAUDE_RUN_SETTINGS as a file path relative to cwd when it does not start with { or [, and merges the sandbox values into that file's JSON", async () => {
  const passed = await passedSettingsOf(
    "child-settings.json",
    JSON.stringify({ env: { FROM_FILE: "1" }, sandbox: { enabled: false } }),
  );
  assert.deepEqual(passed.env, { FROM_FILE: "1" });
  assertSandboxTable(passed);
});

for (const [label, settings, reason] of [
  ["text that is not JSON", "{not json", /not a JSON object/],
  ["a JSON array", "[1]", /not a JSON object/],
  ["a path to a missing file", "missing-settings.json", /could not be read/],
] as const) {
  test(`runClaudeOnce does not start claude and returns a nonzero code with the reason in stderr when CLAUDE_RUN_SETTINGS is ${label}`, async () => {
    const { outcome, argv } = await runWithSettings(settings);
    assert.notEqual(outcome.code, 0);
    assert.match(outcome.stderr, /CLAUDE_RUN_SETTINGS/);
    assert.match(outcome.stderr, reason);
    assert.equal(outcome.timedOut, false);
    assert.equal(argv, undefined, "claude was started");
  });
}

for (const [name, rows, groups] of [
  ["descendants in the root group", "11 10 10", [10]],
  ["direct child in another group", "11 10 11", [10, 11]],
  ["nested descendant in another group", "12 11 12\n11 10 10", [10, 12]],
  ["two descendants in one group", "11 10 11\n12 10 11", [10, 11]],
  ["unrelated orphan", "11 1 11", [10]],
  [
    "launcher group and groups at or below one",
    "11 10 90\n12 10 1\n13 10 0",
    [10],
  ],
  [
    "malformed and blank rows",
    "bad 10 11\n12 10 bad\n13 10 14 extra\n\n ",
    [10],
  ],
] as const) {
  test(`sessionGroups selects groups for ${name}`, () => {
    assert.deepEqual(
      [...sessionGroups(`99 1 90\n  10   99   10\n${rows}`, [10], 99)],
      groups,
    );
  });
}

test(
  "endAll ends a detached grandchild of claude",
  { timeout: 20_000 },
  (context) => checkSessionStop(context, "claude", "endAll"),
);

test(
  "runClaudeOnce times out and ends claude when ps exits 1",
  { timeout: 12_000 },
  async () => {
    const bin = hangingClaude();
    let pid: number | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      writeFileSync(join(bin, "ps"), '#!/bin/sh\n: > "$0.called"\nexit 1\n', {
        mode: 0o755,
      });
      const outcome = await withPath(`${bin}:${process.env.PATH}`, async () => {
        const result = runClaudeOnce({
          prompt: "p",
          model: undefined,
          effort: undefined,
          schema: undefined,
          cwd: bin,
          timeoutMs: 1000,
          onStart: (child) => {
            pid = child;
          },
        });
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("claude survived the timeout")),
            6_000,
          );
        });
        return Promise.race([result, deadline]);
      });
      assert.ok(existsSync(join(bin, "ps.called")), "the failing ps ran");
      assert.equal(outcome.timedOut, true);
      assert.equal(outcome.code, null);
    } finally {
      clearTimeout(timer);
      if (pid && isAlive(pid)) {
        const childPid = pid;
        process.kill(childPid, "SIGKILL");
        await waitFor(() => !isAlive(childPid), 2000);
      }
      rmSync(dirname(bin), { recursive: true, force: true });
    }
  },
);

test(
  "a claude timeout ends its detached grandchild",
  { timeout: 20_000 },
  (context) => checkSessionStop(context, "claude", "timeout"),
);

test("selecting only the seven group cases never invokes ps", () => {
  const dir = mkdtempSync(join(tmpdir(), "session-groups-"));
  try {
    writeFileSync(join(dir, "ps"), '#!/bin/sh\n: > "$0.called"\nexit 127\n', {
      mode: 0o755,
    });
    const result = spawnSync(
      "bun",
      [
        "test",
        "--test-name-pattern",
        "^sessionGroups selects",
        import.meta.filename,
      ],
      {
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /\b7 pass\b/);
    assert.ok(
      !existsSync(join(dir, "ps.called")),
      "ps ran during group selection tests",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "the failing-ps test cleans up claude when its group signal is lost",
  { timeout: 20_000 },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "claude-timeout-cleanup-"));
    const pidFile = join(dir, "pid");
    try {
      const preload = join(dir, "drop-group-signal.ts");
      writeFileSync(
        preload,
        `
import { writeFileSync } from "node:fs";
const kill = process.kill;
process.kill = (pid, signal) => {
  if (pid < -1 && signal === "SIGKILL") {
    writeFileSync(${JSON.stringify(pidFile)}, String(-pid));
    return true;
  }
  const sent = kill(pid, signal);
  if (pid > 1 && signal === "SIGKILL") writeFileSync(${JSON.stringify(join(dir, "stopped"))}, String(pid));
  return sent;
};
`,
      );
      const result = spawnSync(
        "bun",
        [
          "test",
          "--preload",
          preload,
          "--test-name-pattern",
          "^runClaudeOnce times out and ends claude when ps exits 1$",
          import.meta.filename,
        ],
        { encoding: "utf8", env: { ...process.env, TMPDIR: dir } },
      );
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /error: claude survived the timeout/i);
      const pid = readFileSync(pidFile, "utf8");
      assert.equal(
        readFileSync(join(dir, "stopped"), "utf8"),
        pid,
        "cleanup signaled the recorded child directly",
      );
      assert.ok(!isAlive(Number(pid)), "the detached claude survived cleanup");
    } finally {
      if (existsSync(pidFile)) {
        const pid = Number(readFileSync(pidFile, "utf8"));
        if (isAlive(pid)) process.kill(pid, "SIGKILL");
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "a missing grandchild group fails the five-second check and the test stops the survivor",
  { timeout: 20_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "missed-grandchild-"));
    const pidFile = join(dir, "pid");
    try {
      writeFileSync(
        join(dir, "ps"),
        `#!/bin/sh
for file in "$TMPDIR"/session-stop-*/grandchild; do
  if test -f "$file"; then cp "$file" "$SURVIVOR_PID_FILE"; fi
done
exit 0
`,
        { mode: 0o755 },
      );
      const result = spawnSync(
        "bun",
        [
          "test",
          "--test-name-pattern",
          "^a claude timeout ends its detached grandchild$",
          import.meta.filename,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${dir}:${process.env.PATH}`,
            TMPDIR: dir,
            SURVIVOR_PID_FILE: pidFile,
          },
        },
      );
      assert.equal(result.status, 1, result.stderr);
      const pid = Number(readFileSync(pidFile, "utf8"));
      assert.ok(
        result.stderr.includes(`grandchild ${pid} still exists`),
        result.stderr,
      );
      assert.ok(
        await waitFor(() => !isAlive(pid), 5000),
        "grandchild survived test cleanup",
      );
    } finally {
      cleanGrandchild(pidFile);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("group selection follows exactly the selected roots and their descendants regardless of row order", async () => {
  const row = fc.record({
    parent: fc.nat(),
    group: fc.integer({ min: 0, max: 20 }),
    root: fc.boolean(),
  });
  await fc.assert(
    fc.property(fc.array(row, { maxLength: 50 }), (rows) => {
      const roots: number[] = [];
      const expected = new Set<number>();
      const selected = new Set<number>();
      const lines = rows.map(({ parent, group, root }, index) => {
        const pid = index + 100;
        const ppid = 99 + (parent % (index + 1));
        if (root) roots.push(pid);
        if (root || selected.has(ppid)) selected.add(pid);
        if (root) expected.add(pid);
        else if (selected.has(pid) && group > 1 && group !== 9)
          expected.add(group);
        return `${pid} ${ppid} ${root ? pid : group}`;
      });
      for (const order of [lines, lines.toReversed()]) {
        assert.deepEqual(
          sessionGroups(["99 1 9", ...order].join("\n"), roots, 99),
          expected,
        );
      }
    }),
    { seed: 416, numRuns: 2000 },
  );
});

test(
  "a timed out session cannot start a detached child while ps returns its snapshot",
  { timeout: 15000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "session-race-"));
    const file = join(dir, "grandchild");
    try {
      writeFileSync(
        join(dir, "ps"),
        '#!/bin/sh\n/bin/ps "$@"\n: > "${0%/*}/snapshot"\nsleep 0.5\n',
        { mode: 0o755 },
      );
      writeFileSync(
        join(dir, "claude"),
        `#!${bunInterpreter}
console.log("ready");
require("node:fs").writeFileSync("ready", "");
while (!require("node:fs").existsSync("snapshot")) await Bun.sleep(5);
${spawnGrandchild(file)}
await Bun.sleep(20000);`,
        { mode: 0o755 },
      );
      const result = await withPath(`${dir}:${process.env.PATH}`, () =>
        runClaudeOnce({
          cwd: dir,
          prompt: "",
          model: undefined,
          effort: undefined,
          schema: undefined,
          timeoutMs: 2000,
          onStart: () => {
            const ready = join(dir, "ready");
            const deadline = Date.now() + 8_000;
            const pause = new Int32Array(new SharedArrayBuffer(4));
            while (!existsSync(ready) && Date.now() < deadline)
              Atomics.wait(pause, 0, 0, 10);
            assert.ok(
              existsSync(ready),
              "session did not start before the snapshot test",
            );
          },
        }),
      );
      assert.equal(result.stdout.trim(), "ready");
      assert.ok(existsSync(join(dir, "snapshot")));
      assert.ok(result.timedOut);
      assert.ok(!existsSync(file));
    } finally {
      cleanGrandchild(file);
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
