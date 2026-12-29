import { mkdirSync, readFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { hold, holding, setHolding } from "../../scripts/launch/lock.ts";
import {
  callsFor,
  SCHEMA,
  ndjson,
  outcomeOf,
  type ChildOverrides,
  checkSessionId,
  childRun,
  checkSessionCleanup,
  checkSessionStop,
  withProvider,
} from "./fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChildOutcome } from "../../scripts/child/session.ts";
import { agyArgv, agyChild } from "../../scripts/child/agy.ts";

checkSessionCleanup();

const invoke = callsFor("agy");

const COMMON = [
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--sandbox",
  "--disable-slash-commands",
];

const DENIED = ["read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"];

const IMPLEMENTING_SETTINGS = {
  enableTerminalSandbox: true,
  toolPermission: "proceed-in-sandbox",
  allowNonWorkspaceAccess: false,
  agentMode: "accept-edits",
  permissions: { allow: ["read_file(*)"], deny: DENIED },
};

const REVIEWING_SETTINGS = {
  ...IMPLEMENTING_SETTINGS,
  agentMode: "",
  permissions: { allow: ["read_file(*)"], deny: ["write_file(*)", ...DENIED] },
};

function assertArgs(
  argv: string[],
  settings: typeof IMPLEMENTING_SETTINGS,
  ...flags: (string | typeof SCHEMA)[]
) {
  const args = argv.map((value, i) =>
    ["--settings", "--json-schema"].includes(argv[i - 1])
      ? JSON.parse(value)
      : value,
  );
  assert.deepEqual(args, [...COMMON, ...flags, "--settings", settings]);
}

function callOf(extra: ChildOverrides) {
  const model = "gemini-3-pro";
  const given = agyArgv(childRun({ ...extra, model }));
  assert.ok(given.includes("--model"));
  assert.equal(given[given.indexOf("--model") + 1], model);
  assert.ok(!given.includes("--effort"));
  const both = agyArgv(childRun({ ...extra, model, effort: "high" }));
  const at = both.indexOf("--model");
  assert.deepEqual(both.slice(at, at + 4), [
    "--model",
    model,
    "--effort",
    "high",
  ]);
  assert.equal(both.at(-2), "--settings");
  assert.deepEqual(both.slice(0, COMMON.length), COMMON);
  return invoke(extra);
}

test("report schemas preserve implementation access on initial and resumed turns", async () => {
  for (const resume of [undefined, "worker"]) {
    const call = await invoke({ schema: SCHEMA, writeReport: true, resume });
    assertArgs(
      call.argv,
      IMPLEMENTING_SETTINGS,
      ...(resume ? ["--conversation", resume] : []),
      "--json-schema",
      SCHEMA,
    );
  }
});

test("a new implementing session runs agy with the common flags and the implementing settings, in cwd, with the prompt as one NDJSON user event on stdin", async () => {
  const call = await callOf({});
  assertArgs(call.argv, IMPLEMENTING_SETTINGS);
  assert.equal(
    call.stdin,
    `${JSON.stringify({ event: "user", message: { content: "the prompt" } })}\n`,
  );
  assert.equal(call.cwd, call.dir);
});

test("agy adds only the assigned evaluation directory to its read-only workspace", async () => {
  const call = await invoke({
    schema: SCHEMA,
    evidenceDirs: ["/evidence for self"],
  });
  assertArgs(
    call.argv,
    REVIEWING_SETTINGS,
    "--add-dir",
    "/evidence for self",
    "--json-schema",
    SCHEMA,
  );
});

test("a resumed implementing session adds --conversation <id> after the common flags and keeps the implementing settings", async () => {
  const call = await callOf({ resume: "c-impl" });
  assertArgs(call.argv, IMPLEMENTING_SETTINGS, "--conversation", "c-impl");
});

test("the self review resumes the implementing conversation with --conversation <id>, passes the schema inline, and uses the reviewing settings", async () => {
  const call = await callOf({ resume: "c-impl", fork: true, schema: SCHEMA });
  assertArgs(
    call.argv,
    REVIEWING_SETTINGS,
    "--conversation",
    "c-impl",
    "--json-schema",
    SCHEMA,
  );
});

test("the independent review starts a new conversation with --json-schema and the reviewing settings", async () => {
  const call = await callOf({ schema: SCHEMA });
  assertArgs(call.argv, REVIEWING_SETTINGS, "--json-schema", SCHEMA);
});

test("asking a review again resumes its conversation with --conversation <id> and --json-schema", async () => {
  const call = await callOf({ resume: "c-review", schema: SCHEMA });
  assertArgs(
    call.argv,
    REVIEWING_SETTINGS,
    "--conversation",
    "c-review",
    "--json-schema",
    SCHEMA,
  );
});

test("agy registers its actual pid once and cannot start when registration fails", () =>
  withProvider(
    "agy",
    'fs.writeFileSync("started",String(process.pid));',
    async (cwd) => {
      const held = hold(cwd, "implement", cwd);
      assert("started" in held);
      const previous = holding;
      setHolding(held);
      try {
        const children = join(
          cwd,
          "launch-holders",
          process.pid + ".children.json",
        );
        const started = join(cwd, "started");
        const run = childRun({ cwd });
        const first = await agyChild.once(run);
        assert.equal(first.code, 0, first.stderr);
        assert.deepEqual(JSON.parse(readFileSync(children, "utf8")), [
          Number(readFileSync(started, "utf8")),
        ]);
        held.ended();
        unlinkSync(started);
        unlinkSync(children);
        mkdirSync(children);
        const failed = await agyChild.once(run);
        assert.equal(failed.launchFailed, true);
        assert.equal(failed.code, -1);
        assert.match(failed.stderr, /children\.json/);
        assert.equal(failed.timedOut, false);
        assert.equal(existsSync(started), false);
      } finally {
        setHolding(previous);
        held.release();
      }
    },
  ));

test("runAgyOnce calls onSession once with the conversation_id of the first init event while the child is still running", () =>
  checkSessionId(
    "agy",
    [
      { event: "init", conversation_id: "" },
      { event: "init", conversation_id: "c-9" },
    ],
    { event: "init", conversation_id: "c-other" },
    "c-9",
  ));

test(
  "when onSession throws, runAgyOnce ends agy and returns a sessionError naming the conversation id",
  { timeout: 20_000 },
  async () => {
    await withProvider(
      "agy",
      `fs.readFileSync(0, "utf8");
process.stdout.write(JSON.stringify({ event: "init", conversation_id: "c-lost" }) + "\\n");
setTimeout(() => {}, 30000);
`,
      async (dir) => {
        const outcome = await agyChild.once(
          childRun({
            cwd: dir,
            onSession() {
              throw new Error("disk full");
            },
          }),
        );
        assert.equal(outcome.timedOut, false);
        assert.equal(outcome.code, null);
        assert.match(
          String(outcome.sessionError),
          /could not write the conversation id c-lost to launch\.json: disk full/,
        );
      },
    );
  },
);

test(
  "an agy timeout ends its detached grandchild",
  { timeout: 20_000 },
  (context) => checkSessionStop(context, "agy", "timeout"),
);

test(
  "endAll ends a running agy and its detached grandchild",
  { timeout: 20_000 },
  (context) => checkSessionStop(context, "agy", "endAll"),
);

const init = (conversation_id: string) => ({ event: "init", conversation_id });
const resultEvent = (result: unknown) => ({ event: "result", result });
const success = (fields: Record<string, unknown>) =>
  resultEvent({
    status: "SUCCESS",
    conversation_id: "c-1",
    ...fields,
  });
const decode = (events: unknown[], schema?: Record<string, unknown>) =>
  agyChild.decode(outcomeOf({ stdout: ndjson(events) }), childRun({ schema }));

function errorOf({ parsed }: ReturnType<typeof decode>) {
  assert(typeof parsed === "string");
  return parsed;
}

function replyOf(events: unknown[], schema?: Record<string, unknown>) {
  const { parsed } = decode(events, schema);
  if (typeof parsed === "string") assert.fail(parsed);
  return parsed;
}

test("agyReplyOf reads the conversation_id, response, and usage of a SUCCESS result, mapping cache_read_tokens to cached_input_tokens", () => {
  const usage = {
    input_tokens: 30,
    output_tokens: 12,
    thinking_tokens: 5,
    cache_read_tokens: 8,
    total_tokens: 42,
  };
  assert.deepEqual(
    replyOf([init("c-1"), success({ response: "done", usage })]),
    {
      session_id: "c-1",
      result: "done",
      structured_output: null,
      usage: { input_tokens: 30, cached_input_tokens: 8, output_tokens: 12 },
    },
  );
});

test("agyReplyOf takes the session_id from the first init event when the result has no conversation_id", () => {
  const reply = replyOf([
    init("c-first"),
    init("c-second"),
    resultEvent({ status: "SUCCESS", response: "ok" }),
  ]);
  assert.equal(reply.session_id, "c-first");
});

test("agyReplyOf returns an error naming agy when neither the result nor an init event has a conversation_id", () => {
  const turn = decode([resultEvent({ status: "SUCCESS", response: "ok" })]);
  assert.match(errorOf(turn), /agy printed no conversation_id/);
  assert.equal(turn.completedWithoutSession, true);
});

test("agy rejects a result from another conversation than the saved init", () => {
  const turn = decode([
    init("c-first"),
    success({ conversation_id: "c-other", response: "wrong" }),
  ]);
  assert.match(errorOf(turn), /agy changed conversation_id/);
  assert.equal(turn.completedWithoutSession, false);
});

test("agyReplyOf reads the last result event when agy prints more than one", () => {
  const reply = replyOf([
    init("c-1"),
    resultEvent({ status: "ERROR", error: "first" }),
    resultEvent({
      status: "SUCCESS",
      response: "second",
      usage: { input_tokens: 2, output_tokens: 1 },
    }),
  ]);
  assert.equal(reply.result, "second");
  assert.deepEqual(reply.usage, {
    input_tokens: 2,
    cached_input_tokens: 0,
    output_tokens: 1,
  });
});

test("agyReplyOf returns an error with the status and error of a result whose status is not SUCCESS", () => {
  const failed = decode([
    init("c-1"),
    resultEvent({ status: "ERROR", error: "invalid model selection x" }),
  ]);
  assert.match(errorOf(failed), /agy .*ERROR.*invalid model selection x/);
  const missing = decode([
    resultEvent({ conversation_id: "c-1", response: "no status" }),
  ]);
  assert.match(errorOf(missing), /agy .*status undefined/);
});

test("agyReplyOf returns an error naming agy when the result event is missing or its result is not an object", () => {
  const start = init("c-1");
  for (const events of [
    [],
    [start],
    [start, resultEvent("SUCCESS")],
    [start, resultEvent([1])],
    [start, { event: "result" }],
  ]) {
    assert.match(
      errorOf(decode(events, SCHEMA)),
      /agy printed no result event/,
      ndjson(events),
    );
  }
});

test("agyReplyOf counts a usage key that is missing or not a finite number as 0", () => {
  const zero = { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
  const invalid = success({
    response: "",
    usage: { input_tokens: null, output_tokens: "7" },
  });
  assert.deepEqual(replyOf([invalid]).usage, zero);
  const stdout =
    '{"event":"result","result":{"status":"SUCCESS","conversation_id":"c-1","usage":{"input_tokens":1e400}}}';
  const { parsed } = agyChild.decode(outcomeOf({ stdout }), childRun({}));
  assert(typeof parsed !== "string");
  assert.deepEqual(parsed.usage, zero);
  const none = replyOf([success({})]);
  assert.deepEqual(none.usage, zero);
  assert.equal(none.result, "");
});

const findings = { findings: [{ problem: "p" }] };
const response = JSON.stringify(findings);

test("without expectSchema, agyReplyOf returns a null structured_output even when the result carries one", () => {
  const event = success({
    response,
    structured_output: findings,
    json_schema: SCHEMA,
  });
  assert.equal(replyOf([event]).structured_output, null);
});

test("with expectSchema, agyReplyOf reads structured_output when the result has a json_schema, and falls back to parsing the response", () => {
  const valid = success({
    response: `${response}\n${response}`,
    structured_output: findings,
    json_schema: SCHEMA,
  });
  const fallback = success({
    response,
    structured_output: "not an object",
    json_schema: SCHEMA,
  });
  assert.deepEqual(replyOf([valid], SCHEMA).structured_output, findings);
  assert.deepEqual(replyOf([fallback], SCHEMA).structured_output, findings);
});

test("with expectSchema, agyReplyOf ignores a structured_output left from an earlier turn when the result has no json_schema", () => {
  const stale = success({
    response: "prose, not JSON",
    structured_output: { findings: [] },
  });
  const fresh = success({
    response,
    structured_output: { findings: [{ problem: "old" }] },
  });
  assert.equal(replyOf([stale], SCHEMA).structured_output, null);
  assert.deepEqual(replyOf([fresh], SCHEMA).structured_output, findings);
});

test("agyConversationLost is true only for an unsuccessful, untimed agy run whose stderr or result error says the expected conversation was not found", () => {
  const message = 'conversation "c-gone" not found';
  const stderr = `error: ${message}\n`;
  const rejected = (error: unknown) =>
    ndjson([resultEvent({ status: "ERROR", error })]);
  const stdout = rejected(message);
  const completed = ndjson([
    success({ conversation_id: "c-gone", response: "ok" }),
  ]);
  const lost = (extra: Partial<ChildOutcome>, resume = "c-gone") =>
    agyChild.decode(outcomeOf(extra), childRun({ resume })).sessionLost;
  assert.equal(lost({ stdout, stderr }), true);
  assert.equal(lost({ stdout }), true);
  assert.equal(lost({ stdout: rejected({ message }) }), false);
  assert.equal(lost({ stdout }, "c-other"), false);
  assert.equal(lost({ stdout, timedOut: true, code: null }), false);
  assert.equal(lost({ stdout, sessionError: "could not write" }), false);
  assert.equal(lost({ stdout: completed, stderr }), false);
  assert.equal(lost({ stdout: completed, stderr, code: 1 }), true);
  assert.equal(
    lost({
      stdout: rejected("invalid model selection x"),
      stderr: "error: invalid model selection x\n",
    }),
    false,
  );
});
