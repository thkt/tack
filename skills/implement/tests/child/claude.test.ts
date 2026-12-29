import { spawnSync } from "node:child_process";
import { flagValue, useLaunchFixture } from "../fixtures/launcher.ts";
import { waitFor } from "../fixtures/process.ts";
import {
  callsFor,
  childRun,
  outcomeOf,
  withProvider,
  checkSessionCleanup,
  checkSessionStop,
  killRecordedProcess,
  isAlive,
  spawnGrandchild,
} from "./fixture.ts";
import { test } from "node:test";
import * as fc from "fast-check";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeArgv, claudeChild } from "../../scripts/child/claude.ts";
import { type ChildRun, endAll } from "../../scripts/child/session.ts";
import { sessionGroups } from "../../scripts/processes.ts";
import { errorMessage } from "../../scripts/launch/state.ts";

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
  const sessionId = "0b5c1f3e-2a4d-4e6f-8a9b-1c2d3e4f5a6b";
  assert.equal(flagValue(argvOf({ sessionId }), "--session-id"), sessionId);
  assert.ok(!argvOf({}).includes("--session-id"));
});

test("Claude API failures preserve charges without treating error text as a completed answer", () => {
  const turn = claudeChild.decode(
    outcomeOf({
      stdout: JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: true,
        result: "rate limited",
        total_cost_usd: 0.12,
      }),
      durationMs: 24,
    }),
    childRun({}),
  );
  assert.equal(turn.parsed, "rate limited");
  assert.equal(turn.completedWithoutSession, false);
  assert.equal(turn.charge.cost_usd, 0.12);
  assert.equal(turn.charge.duration_ms, 24);
});

test("implementation and verification can use the shell without granting blanket Bash permission", () => {
  for (const run of [{}, { schema: {}, writeReport: true }]) {
    const args = argvOf(run);
    assert.equal(flagValue(args, "--tools"), "Read,Glob,Grep,Write,Edit,Bash");
    assert.equal(flagValue(args, "--permission-prompts"), "none");
    assert.equal(
      flagValue(args, "--allowedTools"),
      "Read,Glob,Grep,Write,Edit",
    );
    assert.ok(!args.includes("--restricted"));
  }
});

for (const role of ["mapping", "resolve"])
  test(role + " can inspect tests without editing or running a shell", () => {
    const args = argvOf({ role });
    assert.equal(flagValue(args, "--tools"), "Read,Glob,Grep");
    assert.ok(args.includes("--restricted"));
    assert.ok(!args.includes("--allowedTools"));
  });

test("Claude can read the assigned evaluation directory", () => {
  const argv = argvOf({ schema: {}, evidenceDirs: ["/evidence for self"] });
  assert.equal(flagValue(argv, "--add-dir"), "/evidence for self");
  assert.ok(!argvOf({ schema: {} }).includes("--add-dir"));
});

async function withEnv<T>(
  name: "PATH" | "CLAUDE_RUN_SETTINGS",
  value: string | undefined,
  run: () => Promise<T>,
) {
  const before = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
}

const invoke = callsFor("claude");
const hangingClaude = (run: (dir: string) => Promise<void>) =>
  withProvider(
    "claude",
    'fs.writeFileSync("pid", String(process.pid)); setTimeout(() => {}, 60_000);',
    async (dir) => {
      try {
        await run(dir);
      } finally {
        const pid = killRecordedProcess(join(dir, "pid"));
        if (pid) assert.ok(await waitFor(() => !isAlive(pid), 2000));
      }
    },
  );

test("runClaudeOnce sends the prompt in cwd with the requested schema, effort and enforced sandbox", async () => {
  const schema = { type: "object", properties: { status: { type: "string" } } };
  const call = await withEnv(
    "CLAUDE_RUN_SETTINGS",
    '{"sandbox":{"enabled":false}}',
    () =>
      invoke({
        prompt: "implement 本文",
        model: "opus",
        effort: "high",
        schema,
      }),
  );
  assert.ok(call.argv.includes("-p"));
  assert.equal(flagValue(call.argv, "--effort"), "high");
  assert.deepEqual(JSON.parse(flagValue(call.argv, "--json-schema")), schema);
  assert.equal(call.argv.filter((arg) => arg === "--settings").length, 1);
  assert.equal(
    JSON.parse(flagValue(call.argv, "--settings")).sandbox.enabled,
    true,
  );
  assert.equal(call.stdin, "implement 本文");
  assert.equal(call.cwd, call.dir);
});

test("runClaudeOnce with no claude on PATH returns code -1, an stderr naming ENOENT, and timedOut false", async () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), "claude-child-none-"));
  const dir = directory.path;
  const outcome = await withEnv("PATH", "/nonexistent", () =>
    claudeChild.once(childRun({ cwd: dir, model: "opus" })),
  );
  assert.equal(outcome.code, -1);
  assert.match(outcome.stderr, /ENOENT/);
  assert.equal(outcome.launchFailed, true);
  assert.equal(outcome.timedOut, false);
});

for (const timedOut of [true, false]) {
  test(`${timedOut ? "timeout" : "endAll"} ends a running claude with code null and timedOut ${timedOut}`, async () => {
    await hangingClaude(async (cwd) => {
      const result = claudeChild.once(
        childRun({ cwd, model: "opus", timeoutMs: timedOut ? 1000 : 60_000 }),
      );
      const ready = await waitFor(() => existsSync(join(cwd, "pid")), 5000);
      if (!timedOut) endAll();
      assert.ok(ready);
      const outcome = await result;
      assert.equal(outcome.code, null);
      assert.equal(outcome.timedOut, timedOut);
    });
  });
}

const GITHUB_HOSTS = ["github.com", "api.github.com", "*.github.com"];

async function passedSettingsOf(settings?: string) {
  const { argv } = await withEnv("CLAUDE_RUN_SETTINGS", settings, () =>
    invoke({ model: "opus" }),
  );
  assert.equal(argv.at(-2), "--settings");
  const passed = JSON.parse(flagValue(argv, "--settings"));
  assert.partialDeepStrictEqual(passed.sandbox, {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    network: { strictAllowlist: true },
  });
  const { deniedDomains } = passed.sandbox.network;
  assert.ok(Array.isArray(deniedDomains));
  for (const host of GITHUB_HOSTS)
    assert.ok(deniedDomains.includes(host), host);
  return passed;
}

test("runClaudeOnce without CLAUDE_RUN_SETTINGS passes --settings with the sandbox enabled, failIfUnavailable, no unsandboxed commands, strictAllowlist, and the three GitHub hosts denied", async () => {
  await passedSettingsOf();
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
  await passedSettingsOf(JSON.stringify(opposite));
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
    ...GITHUB_HOSTS,
  ]);
});

for (const [label, settings] of [
  ["text that is not JSON", "{not json"],
  ["a JSON array", "[1]"],
  ["a path to a JSON file", join(import.meta.dir, "../../../package.json")],
] as const) {
  test(`runClaudeOnce does not start claude and returns a nonzero code with the reason in stderr when CLAUDE_RUN_SETTINGS is ${label}`, async () => {
    await withProvider(
      "claude",
      'fs.writeFileSync("started","")',
      async (cwd) => {
        const outcome = await withEnv("CLAUDE_RUN_SETTINGS", settings, () =>
          claudeChild.once(childRun({ cwd, model: "opus" })),
        );
        assert.notEqual(outcome.code, 0);
        assert.equal(outcome.launchFailed, true);
        assert.match(
          outcome.stderr,
          /CLAUDE_RUN_SETTINGS is not a JSON object/,
        );
        assert.equal(outcome.timedOut, false);
        assert.ok(!existsSync(join(cwd, "started")), "claude was started");
      },
    );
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

function preparePs(dir: string, body: string) {
  const path = join(dir, "ps");
  writeFileSync(path, '#!/bin/sh\n[ "$1" = --probe ] && exit 0\n' + body, {
    mode: 0o755,
  });
  assert.equal(spawnSync(path, ["--probe"]).status, 0);
}

test(
  "runClaudeOnce times out and ends claude when ps exits 1",
  { timeout: 12_000 },
  async () => {
    await hangingClaude(async (cwd) => {
      preparePs(cwd, ': > "$0.called"\nexit 1\n');
      const result = claudeChild.once(childRun({ cwd, timeoutMs: 1000 }));
      let timer: NodeJS.Timeout | undefined;
      try {
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("claude survived the timeout")),
            6_000,
          );
        });
        const outcome = await Promise.race([result, deadline]);
        assert.ok(existsSync(join(cwd, "ps.called")), "the failing ps ran");
        assert.equal(outcome.timedOut, true);
        assert.equal(outcome.code, null);
      } finally {
        clearTimeout(timer);
      }
    });
  },
);

test(
  "a claude timeout ends its detached grandchild",
  { timeout: 20_000 },
  (context) => checkSessionStop(context, "claude", "timeout"),
);

test("selecting only the seven group cases never invokes ps", () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), "session-groups-"));
  const dir = directory.path;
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
});

test(
  "the failing-ps test cleans up claude when its group signal is lost",
  { timeout: 20_000 },
  () => {
    using temp = mkdtempDisposableSync(
      join(tmpdir(), "claude-timeout-cleanup-"),
    );
    const dir = temp.path;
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
      killRecordedProcess(pidFile);
    }
  },
);

test(
  "a missing grandchild group fails the five-second check and the test stops the survivor",
  { timeout: 20_000 },
  async () => {
    using temp = mkdtempDisposableSync(join(tmpdir(), "missed-grandchild-"));
    const dir = temp.path;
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
      killRecordedProcess(pidFile);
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
    await withProvider(
      "claude",
      `
console.log("ready");
while (!fs.existsSync("snapshot")) await Bun.sleep(5);
${spawnGrandchild("grandchild")}
await Bun.sleep(20000);`,
      async (dir) => {
        const file = join(dir, "grandchild");
        preparePs(dir, '/bin/ps "$@"\n: > "${0%/*}/snapshot"\nsleep 0.5\n');
        try {
          const result = await claudeChild.once(
            childRun({ cwd: dir, prompt: "", timeoutMs: 2000 }),
          );
          assert.equal(result.stdout.trim(), "ready");
          assert.ok(existsSync(join(dir, "snapshot")));
          assert.ok(result.timedOut);
          assert.ok(!existsSync(file));
        } finally {
          killRecordedProcess(file);
        }
      },
    );
  },
);
