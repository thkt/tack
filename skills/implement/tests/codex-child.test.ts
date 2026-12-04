/// <reference types="node" />
import { checkSessionStop } from "./_session-fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildRun } from "../scripts/claude-child.ts";
import { codexReplyOf, runCodexOnce } from "../scripts/codex-child.ts";

interface Call {
  argv: string[];
  stdin: string;
  cwd: string;
  schema: unknown;
}

const SCHEMA = { type: "object", additionalProperties: false, required: ["findings"], properties: { findings: { type: "array" } } };

const callOf = async (extra: Partial<ChildRun>): Promise<Call & { dir: string }> => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "codex-run-once-")));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "codex"),
    `#!/usr/bin/env bun
const fs = require("node:fs");
const argv = process.argv.slice(2);
const at = argv.indexOf("--output-schema");
const schema = at < 0 ? null : JSON.parse(fs.readFileSync(argv[at + 1], "utf8"));
fs.writeFileSync(${JSON.stringify(join(dir, "call.json"))}, JSON.stringify({ argv, stdin: fs.readFileSync(0, "utf8"), cwd: process.cwd(), schema }));
`,
    { mode: 0o755 },
  );
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  try {
    const outcome = await runCodexOnce({ prompt: "the prompt", model: undefined, effort: undefined, schema: undefined, cwd: dir, timeoutMs: 60_000, ...extra });
    assert.equal(outcome.code, 0, outcome.stderr);
    return { ...JSON.parse(readFileSync(join(dir, "call.json"), "utf8")), dir };
  } finally {
    process.env.PATH = before;
    rmSync(dir, { recursive: true, force: true });
  }
};

const COMMON = ["-c", 'approval_policy="never"', "-c", 'shell_environment_policy.inherit="core"'];

const schemaFileOf = (argv: string[]): string => argv[argv.indexOf("--output-schema") + 1];

test("a new implementing session runs codex exec --json -s workspace-write -C <cwd>, the common settings, and - with the prompt on stdin in cwd", async () => {
  const call = await callOf({});
  assert.deepEqual(call.argv, ["exec", "--json", "-s", "workspace-write", "-C", call.dir, ...COMMON, "-"]);
  assert.equal(call.stdin, "the prompt");
  assert.equal(call.cwd, call.dir);
});

test("a resumed implementing session runs codex exec resume <id> --json with sandbox_mode workspace-write, the common settings, and -", async () => {
  const call = await callOf({ resume: "t-impl" });
  assert.deepEqual(call.argv, ["exec", "resume", "t-impl", "--json", "-c", 'sandbox_mode="workspace-write"', ...COMMON, "-"]);
  assert.equal(call.cwd, call.dir);
});

test("the self review runs codex exec fork <id> --json --output-schema <file> with sandbox_mode read-only, and the file holds the schema", async () => {
  const call = await callOf({ resume: "t-impl", fork: true, schema: SCHEMA });
  assert.deepEqual(call.argv, ["exec", "fork", "t-impl", "--json", "--output-schema", schemaFileOf(call.argv), "-c", 'sandbox_mode="read-only"', ...COMMON, "-"]);
  assert.deepEqual(call.schema, SCHEMA);
  assert.ok(!schemaFileOf(call.argv).startsWith(call.dir), "the schema file is outside the working directory");
  assert.ok(!existsSync(schemaFileOf(call.argv)), "the schema file is removed after the child ends");
});

test("the independent review runs codex exec --json -s read-only -C <cwd> --output-schema <file>, the common settings, and -", async () => {
  const call = await callOf({ schema: SCHEMA });
  assert.deepEqual(call.argv, ["exec", "--json", "-s", "read-only", "-C", call.dir, "--output-schema", schemaFileOf(call.argv), ...COMMON, "-"]);
  assert.deepEqual(call.schema, SCHEMA);
});

test("asking a review again runs codex exec resume <review id> --json --output-schema <file> with sandbox_mode read-only", async () => {
  const call = await callOf({ resume: "t-review", schema: SCHEMA });
  assert.deepEqual(call.argv, ["exec", "resume", "t-review", "--json", "--output-schema", schemaFileOf(call.argv), "-c", 'sandbox_mode="read-only"', ...COMMON, "-"]);
});

test("every call passes -m only when a model is given, and model_reasoning_effort only when an effort is given", async () => {
  for (const extra of [{}, { resume: "t-impl" }, { resume: "t-impl", fork: true, schema: SCHEMA }, { schema: SCHEMA }, { resume: "t-review", schema: SCHEMA }]) {
    const plain = (await callOf(extra)).argv;
    assert.ok(!plain.includes("-m"), JSON.stringify(extra));
    assert.ok(!plain.some((arg) => arg.startsWith("model_reasoning_effort")), JSON.stringify(extra));
    const given = (await callOf({ ...extra, model: "gpt-5.5", effort: "high" })).argv;
    const at = given.indexOf("-m");
    assert.deepEqual(given.slice(at, at + 4), ["-m", "gpt-5.5", "-c", 'model_reasoning_effort="high"'], JSON.stringify(extra));
    assert.equal(given[given.length - 1], "-");
    for (const setting of ['approval_policy="never"', 'shell_environment_policy.inherit="core"']) {
      assert.equal(given[given.indexOf(setting) - 1], "-c", setting);
    }
  }
});

test("runCodexOnce calls onSession once with the thread_id of thread.started while the child is still running", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "codex-run-session-")));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const marker = join(dir, "seen");
  writeFileSync(
    join(bin, "codex"),
    `#!/usr/bin/env bun
const fs = require("node:fs");
fs.readFileSync(0, "utf8");
process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "t-9" }) + "\\n");
const until = Date.now() + 10000;
while (!fs.existsSync(${JSON.stringify(marker)}) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "t-other" }) + "\\n");
process.exit(fs.existsSync(${JSON.stringify(marker)}) ? 0 : 7);
`,
    { mode: 0o755 },
  );
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  try {
    const seen: string[] = [];
    const outcome = await runCodexOnce({
      prompt: "p",
      model: undefined,
      effort: undefined,
      schema: undefined,
      cwd: dir,
      timeoutMs: 60_000,
      onSession: (id) => {
        seen.push(id);
        writeFileSync(marker, "");
      },
    });
    assert.equal(outcome.code, 0, outcome.stderr);
    assert.deepEqual(seen, ["t-9"]);
  } finally {
    process.env.PATH = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a codex timeout ends its detached grandchild", { timeout: 20_000 }, (context) => checkSessionStop(context, "codex", "timeout"));

test("when one codex exec prints turn.completed twice, the reply usage is the usage of the second", () => {
  const first = { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 };
  const second = { input_tokens: 25, cached_input_tokens: 9, output_tokens: 7 };
  const stdout = [
    { type: "thread.started", thread_id: "t-1" },
    { type: "turn.completed", usage: first },
    { type: "turn.completed", usage: second },
  ].map((event) => JSON.stringify(event)).join("\n");
  const reply = codexReplyOf(stdout);
  assert.equal(typeof reply, "object");
  assert.deepEqual((reply as Record<string, unknown>).usage, second);
});
