/// <reference types="node" />
import { checkSessionStop } from "./_session-fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildOutcome, ChildRun } from "../scripts/claude-child.ts";
import { agyConversationLost, agyReplyOf, runAgyOnce } from "../scripts/agy-child.ts";

interface Call {
  argv: string[];
  stdin: string;
  cwd: string;
}

const SCHEMA = { type: "object", additionalProperties: false, required: ["findings"], properties: { findings: { type: "array" } } };

const withFakeAgy = async <T>(script: string, body: (dir: string) => Promise<T>): Promise<T> => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-")));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "agy"), `#!/usr/bin/env bun\nconst fs = require("node:fs");\n${script}`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  try {
    return await body(dir);
  } finally {
    process.env.PATH = before;
    rmSync(dir, { recursive: true, force: true });
  }
};

const callOf = (extra: Partial<ChildRun>): Promise<Call & { dir: string }> =>
  withFakeAgy(
    `fs.writeFileSync(process.cwd() + "/call.json", JSON.stringify({ argv: process.argv.slice(2), stdin: fs.readFileSync(0, "utf8"), cwd: process.cwd() }));\n`,
    async (dir) => {
      const outcome = await runAgyOnce({ prompt: "the prompt", model: undefined, effort: undefined, schema: undefined, cwd: dir, timeoutMs: 60_000, ...extra });
      assert.equal(outcome.code, 0, outcome.stderr);
      return { ...JSON.parse(readFileSync(join(dir, "call.json"), "utf8")), dir };
    },
  );

const COMMON = ["--input-format", "stream-json", "--output-format", "stream-json", "--sandbox", "--disable-slash-commands"];

const DENIED = ["read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"];

const IMPLEMENTING_SETTINGS = {
  enableTerminalSandbox: true,
  toolPermission: "proceed-in-sandbox",
  allowNonWorkspaceAccess: false,
  agentMode: "accept-edits",
  permissions: { allow: ["read_file(*)"], deny: DENIED },
};

const REVIEWING_SETTINGS = {
  enableTerminalSandbox: true,
  toolPermission: "proceed-in-sandbox",
  allowNonWorkspaceAccess: false,
  agentMode: "",
  permissions: { allow: ["read_file(*)"], deny: ["write_file(*)", ...DENIED] },
};

const settingsArgs = (settings: Record<string, unknown>) => ["--settings", JSON.stringify(settings)];

test("a new implementing session runs agy with the common flags and the implementing settings, in cwd, with the prompt as one NDJSON user event on stdin", async () => {
  const call = await callOf({});
  assert.deepEqual(call.argv, [...COMMON, ...settingsArgs(IMPLEMENTING_SETTINGS)]);
  assert.equal(call.stdin, `${JSON.stringify({ event: "user", message: { content: "the prompt" } })}\n`);
  assert.deepEqual(call.stdin.split("\n"), [JSON.stringify({ event: "user", message: { content: "the prompt" } }), ""]);
  assert.equal(call.cwd, call.dir);
});

test("a resumed implementing session adds --conversation <id> after the common flags and keeps the implementing settings", async () => {
  const call = await callOf({ resume: "c-impl" });
  assert.deepEqual(call.argv, [...COMMON, "--conversation", "c-impl", ...settingsArgs(IMPLEMENTING_SETTINGS)]);
});

test("the self review resumes the implementing conversation with --conversation <id>, passes the schema inline, and uses the reviewing settings", async () => {
  const call = await callOf({ resume: "c-impl", fork: true, schema: SCHEMA });
  assert.deepEqual(call.argv, [...COMMON, "--conversation", "c-impl", "--json-schema", JSON.stringify(SCHEMA), ...settingsArgs(REVIEWING_SETTINGS)]);
});

test("the independent review starts a new conversation with --json-schema and the reviewing settings", async () => {
  const call = await callOf({ schema: SCHEMA });
  assert.deepEqual(call.argv, [...COMMON, "--json-schema", JSON.stringify(SCHEMA), ...settingsArgs(REVIEWING_SETTINGS)]);
});

test("asking a review again resumes its conversation with --conversation <id> and --json-schema", async () => {
  const call = await callOf({ resume: "c-review", schema: SCHEMA });
  assert.deepEqual(call.argv, [...COMMON, "--conversation", "c-review", "--json-schema", JSON.stringify(SCHEMA), ...settingsArgs(REVIEWING_SETTINGS)]);
});

test("every call passes --model only when a model is given and --effort only when an effort is given, and always ends with --settings", async () => {
  for (const extra of [{}, { resume: "c-impl" }, { resume: "c-impl", fork: true, schema: SCHEMA }, { schema: SCHEMA }, { resume: "c-review", schema: SCHEMA }]) {
    const plain = (await callOf(extra)).argv;
    assert.ok(!plain.includes("--model"), JSON.stringify(extra));
    assert.ok(!plain.includes("--effort"), JSON.stringify(extra));
    const given = (await callOf({ ...extra, model: "gemini-3-pro" })).argv;
    assert.equal(given[given.indexOf("--model") + 1], "gemini-3-pro", JSON.stringify(extra));
    assert.ok(!given.includes("--effort"), JSON.stringify(extra));
    const both = (await callOf({ ...extra, model: "gemini-3-pro", effort: "high" })).argv;
    const at = both.indexOf("--model");
    assert.deepEqual(both.slice(at, at + 4), ["--model", "gemini-3-pro", "--effort", "high"], JSON.stringify(extra));
    assert.equal(both[both.length - 2], "--settings", JSON.stringify(extra));
    for (const flag of ["--sandbox", "--disable-slash-commands"]) assert.ok(both.includes(flag), flag);
  }
});

test("runAgyOnce calls onSession once with the conversation_id of the first init event while the child is still running", async () => {
  await withFakeAgy(
    `fs.readFileSync(0, "utf8");
const marker = process.cwd() + "/seen";
process.stdout.write(JSON.stringify({ event: "init", conversation_id: "" }) + "\\n");
process.stdout.write(JSON.stringify({ event: "init", conversation_id: "c-9" }) + "\\n");
const until = Date.now() + 10000;
while (!fs.existsSync(marker) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
process.stdout.write(JSON.stringify({ event: "init", conversation_id: "c-other" }) + "\\n");
process.exit(fs.existsSync(marker) ? 0 : 7);
`,
    async (dir) => {
      const seen: string[] = [];
      const outcome = await runAgyOnce({
        prompt: "p", model: undefined, effort: undefined, schema: undefined, cwd: dir, timeoutMs: 60_000,
        onSession: (id) => {
          seen.push(id);
          writeFileSync(join(dir, "seen"), "");
        },
      });
      assert.equal(outcome.code, 0, outcome.stderr);
      assert.deepEqual(seen, ["c-9"]);
      assert.equal(outcome.sessionError, undefined);
    },
  );
});

test("when onSession throws, runAgyOnce ends agy and returns a sessionError naming the conversation id", { timeout: 20_000 }, async () => {
  await withFakeAgy(
    `fs.readFileSync(0, "utf8");
process.stdout.write(JSON.stringify({ event: "init", conversation_id: "c-lost" }) + "\\n");
setTimeout(() => {}, 30000);
`,
    async (dir) => {
      const outcome = await runAgyOnce({
        prompt: "p", model: undefined, effort: undefined, schema: undefined, cwd: dir, timeoutMs: 60_000,
        onSession: () => {
          throw new Error("disk full");
        },
      });
      assert.equal(outcome.timedOut, false);
      assert.equal(outcome.code, null);
      assert.match(String(outcome.sessionError), /could not write the conversation id c-lost to launch\.json: disk full/);
    },
  );
});

test("an agy timeout ends its detached grandchild", { timeout: 20_000 }, (context) => checkSessionStop(context, "agy", "timeout"));

test("endAll ends a running agy and its detached grandchild", { timeout: 20_000 }, (context) => checkSessionStop(context, "agy", "endAll"));

const ndjson = (events: unknown[]): string => events.map((event) => JSON.stringify(event)).join("\n");

const RAW_USAGE = { input_tokens: 30, output_tokens: 12, thinking_tokens: 5, cache_read_tokens: 8, total_tokens: 42 };

const resultEvent = (result: Record<string, unknown>) => ({ event: "result", result });

test("agyReplyOf reads the conversation_id, response, and usage of a SUCCESS result, mapping cache_read_tokens to cached_input_tokens", () => {
  const reply = agyReplyOf(
    ndjson([{ event: "init", conversation_id: "c-1" }, resultEvent({ status: "SUCCESS", conversation_id: "c-1", response: "done", usage: RAW_USAGE })]),
    false,
  );
  assert.deepEqual(reply, { session_id: "c-1", result: "done", structured_output: null, usage: { input_tokens: 30, cached_input_tokens: 8, output_tokens: 12 } });
});

test("agyReplyOf takes the session_id from the first init event when the result has no conversation_id", () => {
  const reply = agyReplyOf(
    ndjson([{ event: "init", conversation_id: "c-first" }, { event: "init", conversation_id: "c-second" }, resultEvent({ status: "SUCCESS", response: "ok" })]),
    false,
  ) as Record<string, unknown>;
  assert.equal(reply.session_id, "c-first");
});

test("agyReplyOf returns an error naming agy when neither the result nor an init event has a conversation_id", () => {
  const reply = agyReplyOf(ndjson([resultEvent({ status: "SUCCESS", response: "ok" })]), false);
  assert.equal(typeof reply, "string");
  assert.match(String(reply), /agy/);
});

test("agyReplyOf reads the last result event when agy prints more than one", () => {
  const reply = agyReplyOf(
    ndjson([
      { event: "init", conversation_id: "c-1" },
      resultEvent({ status: "ERROR", error: "first" }),
      resultEvent({ status: "SUCCESS", response: "second", usage: { input_tokens: 2, output_tokens: 1 } }),
    ]),
    false,
  ) as Record<string, unknown>;
  assert.equal(reply.result, "second");
  assert.deepEqual(reply.usage, { input_tokens: 2, cached_input_tokens: 0, output_tokens: 1 });
});

test("agyReplyOf returns an error with the status and error of a result whose status is not SUCCESS", () => {
  const reply = agyReplyOf(ndjson([{ event: "init", conversation_id: "c-1" }, resultEvent({ status: "ERROR", error: "invalid model selection x" })]), false);
  assert.equal(typeof reply, "string");
  assert.match(String(reply), /agy/);
  assert.match(String(reply), /ERROR/);
  assert.match(String(reply), /invalid model selection x/);
  assert.equal(typeof agyReplyOf(ndjson([resultEvent({ conversation_id: "c-1", response: "no status" })]), false), "string");
});

test("agyReplyOf returns an error naming agy when the result event is missing or its result is not an object", () => {
  for (const stdout of [
    ndjson([{ event: "init", conversation_id: "c-1" }]),
    ndjson([{ event: "init", conversation_id: "c-1" }, { event: "result", result: "SUCCESS" }]),
    ndjson([{ event: "init", conversation_id: "c-1" }, { event: "result", result: [1] }]),
    ndjson([{ event: "init", conversation_id: "c-1" }, { event: "result" }]),
    "",
  ]) {
    const reply = agyReplyOf(stdout, true);
    assert.equal(typeof reply, "string", stdout);
    assert.match(String(reply), /agy/, stdout);
  }
});

test("agyReplyOf counts a usage key that is missing or not a finite number as 0", () => {
  const reply = agyReplyOf(
    ndjson([resultEvent({ status: "SUCCESS", conversation_id: "c-1", response: "", usage: { input_tokens: Number.POSITIVE_INFINITY, output_tokens: "7" } })]),
    false,
  ) as Record<string, unknown>;
  assert.deepEqual(reply.usage, { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 });
  const none = agyReplyOf(ndjson([resultEvent({ status: "SUCCESS", conversation_id: "c-1" })]), false) as Record<string, unknown>;
  assert.deepEqual(none.usage, { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 });
  assert.equal(none.result, "");
});

test("without expectSchema, agyReplyOf returns a null structured_output even when the result carries one", () => {
  const reply = agyReplyOf(
    ndjson([resultEvent({ status: "SUCCESS", conversation_id: "c-1", response: '{"findings":[]}', structured_output: { findings: [] }, json_schema: SCHEMA })]),
    false,
  ) as Record<string, unknown>;
  assert.equal(reply.structured_output, null);
});

test("with expectSchema, agyReplyOf reads structured_output when the result has a json_schema, and falls back to parsing the response", () => {
  const given = { findings: [{ problem: "p" }] };
  const withSchema = agyReplyOf(
    ndjson([resultEvent({ status: "SUCCESS", conversation_id: "c-1", response: `${JSON.stringify(given)}\n${JSON.stringify(given)}`, structured_output: given, json_schema: SCHEMA })]),
    true,
  ) as Record<string, unknown>;
  assert.deepEqual(withSchema.structured_output, given);
  const parsed = agyReplyOf(
    ndjson([resultEvent({ status: "SUCCESS", conversation_id: "c-1", response: JSON.stringify(given), structured_output: "not an object", json_schema: SCHEMA })]),
    true,
  ) as Record<string, unknown>;
  assert.deepEqual(parsed.structured_output, given);
});

test("with expectSchema, agyReplyOf ignores a structured_output left from an earlier turn when the result has no json_schema", () => {
  const stale = agyReplyOf(
    ndjson([resultEvent({ status: "SUCCESS", conversation_id: "c-1", response: "prose, not JSON", structured_output: { findings: [] } })]),
    true,
  ) as Record<string, unknown>;
  assert.equal(stale.structured_output, null);
  const fromResponse = agyReplyOf(
    ndjson([resultEvent({ status: "SUCCESS", conversation_id: "c-1", response: '{"findings":[]}', structured_output: { findings: [{ problem: "old" }] } })]),
    true,
  ) as Record<string, unknown>;
  assert.deepEqual(fromResponse.structured_output, { findings: [] });
});

const lostOutcome = (extra: Partial<ChildOutcome>): ChildOutcome => ({ code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1, ...extra });

const NOT_FOUND = 'conversation "c-gone" not found';

test("agyConversationLost is true only for an unsuccessful, untimed agy run whose stderr or result error says the expected conversation was not found", () => {
  const errorResult = ndjson([resultEvent({ status: "ERROR", error: NOT_FOUND })]);
  assert.equal(agyConversationLost(lostOutcome({ stdout: errorResult, stderr: `error: ${NOT_FOUND}\n` }), "c-gone"), true);
  assert.equal(agyConversationLost(lostOutcome({ stdout: errorResult }), "c-gone"), true);
  assert.equal(agyConversationLost(lostOutcome({ code: 1, stderr: `error: ${NOT_FOUND}\n` }), "c-gone"), true);
  assert.equal(agyConversationLost(lostOutcome({ stdout: ndjson([resultEvent({ status: "ERROR", error: { message: NOT_FOUND } })]) }), "c-gone"), false);
  assert.equal(agyConversationLost(lostOutcome({ stdout: errorResult }), "c-other"), false);
  assert.equal(agyConversationLost(lostOutcome({ stdout: errorResult, timedOut: true, code: null }), "c-gone"), false);
  assert.equal(agyConversationLost(lostOutcome({ stdout: errorResult, sessionError: "could not write" }), "c-gone"), false);
  const succeeded = ndjson([resultEvent({ status: "SUCCESS", conversation_id: "c-gone", response: "ok" })]);
  assert.equal(agyConversationLost(lostOutcome({ stdout: succeeded, stderr: `error: ${NOT_FOUND}\n` }), "c-gone"), false);
  assert.equal(agyConversationLost(lostOutcome({ code: 1, stdout: succeeded, stderr: `error: ${NOT_FOUND}\n` }), "c-gone"), true);
  assert.equal(agyConversationLost(lostOutcome({ stdout: ndjson([resultEvent({ status: "ERROR", error: "invalid model selection x" })]), stderr: "error: invalid model selection x\n" }), "c-gone"), false);
});
