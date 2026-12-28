import { mkdirSync, readFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { hold } from "../../scripts/launch-lock.ts";
import { holding, setHolding } from "../../scripts/launch-state.ts";
import {
  callsFor,
  ndjson,
  outcomeOf,
  type ChildOverrides,
  checkSessionId,
  childRun,
  checkSessionCleanup,
  checkSessionStop,
  withProvider,
} from "./_session-fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChildOutcome } from "../../scripts/child/session.ts";
import { agyArgv, agyChild } from "../../scripts/child/agy.ts";

checkSessionCleanup();

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["findings"],
  properties: { findings: { type: "array" } },
};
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
  enableTerminalSandbox: true,
  toolPermission: "proceed-in-sandbox",
  allowNonWorkspaceAccess: false,
  agentMode: "",
  permissions: { allow: ["read_file(*)"], deny: ["write_file(*)", ...DENIED] },
};

const settingsArgs = (settings: Record<string, unknown>) => [
  "--settings",
  JSON.stringify(settings),
];

function callOf(extra: ChildOverrides) {
  const given = agyArgv(childRun({ ...extra, model: "gemini-3-pro" }));
  assert.equal(given[given.indexOf("--model") + 1], "gemini-3-pro");
  assert.ok(!given.includes("--effort"));
  const both = agyArgv(
    childRun({ ...extra, model: "gemini-3-pro", effort: "high" }),
  );
  const at = both.indexOf("--model");
  assert.deepEqual(both.slice(at, at + 4), [
    "--model",
    "gemini-3-pro",
    "--effort",
    "high",
  ]);
  assert.equal(both.at(-2), "--settings");
  for (const flag of ["--sandbox", "--disable-slash-commands"])
    assert.ok(both.includes(flag), flag);
  return invoke(extra);
}

test("report schemas preserve implementation access on initial and resumed turns", async () => {
  for (const resume of [undefined, "worker"]) {
    const call = await invoke({ schema: SCHEMA, writeReport: true, resume });
    assert.equal(
      call.argv[call.argv.indexOf("--json-schema") + 1],
      JSON.stringify(SCHEMA),
    );
    assert.deepEqual(call.argv.slice(-2), settingsArgs(IMPLEMENTING_SETTINGS));
  }
});

test("a new implementing session runs agy with the common flags and the implementing settings, in cwd, with the prompt as one NDJSON user event on stdin", async () => {
  const call = await callOf({});
  assert.deepEqual(call.argv, [
    ...COMMON,
    ...settingsArgs(IMPLEMENTING_SETTINGS),
  ]);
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
  assert.deepEqual(call.argv, [
    ...COMMON,
    "--add-dir",
    "/evidence for self",
    "--json-schema",
    JSON.stringify(SCHEMA),
    ...settingsArgs(REVIEWING_SETTINGS),
  ]);
});

test("a resumed implementing session adds --conversation <id> after the common flags and keeps the implementing settings", async () => {
  const call = await callOf({ resume: "c-impl" });
  assert.deepEqual(call.argv, [
    ...COMMON,
    "--conversation",
    "c-impl",
    ...settingsArgs(IMPLEMENTING_SETTINGS),
  ]);
});

test("the self review resumes the implementing conversation with --conversation <id>, passes the schema inline, and uses the reviewing settings", async () => {
  const call = await callOf({ resume: "c-impl", fork: true, schema: SCHEMA });
  assert.deepEqual(call.argv, [
    ...COMMON,
    "--conversation",
    "c-impl",
    "--json-schema",
    JSON.stringify(SCHEMA),
    ...settingsArgs(REVIEWING_SETTINGS),
  ]);
});

test("the independent review starts a new conversation with --json-schema and the reviewing settings", async () => {
  const call = await callOf({ schema: SCHEMA });
  assert.deepEqual(call.argv, [
    ...COMMON,
    "--json-schema",
    JSON.stringify(SCHEMA),
    ...settingsArgs(REVIEWING_SETTINGS),
  ]);
});

test("asking a review again resumes its conversation with --conversation <id> and --json-schema", async () => {
  const call = await callOf({ resume: "c-review", schema: SCHEMA });
  assert.deepEqual(call.argv, [
    ...COMMON,
    "--conversation",
    "c-review",
    "--json-schema",
    JSON.stringify(SCHEMA),
    ...settingsArgs(REVIEWING_SETTINGS),
  ]);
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
        const outcome = await agyChild.once({
          prompt: "p",
          model: undefined,
          effort: undefined,
          schema: undefined,
          cwd: dir,
          timeoutMs: 60_000,
          onSession: () => {
            throw new Error("disk full");
          },
        });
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

const agyReplyOf = (stdout: string, expectSchema: boolean) =>
  agyChild.decode(
    outcomeOf({ stdout }),
    childRun({ schema: expectSchema ? SCHEMA : undefined }),
  ).parsed;

const agyConversationLost = (outcome: ChildOutcome, resume: string) =>
  agyChild.decode(outcome, childRun({ resume })).sessionLost;

const RAW_USAGE = {
  input_tokens: 30,
  output_tokens: 12,
  thinking_tokens: 5,
  cache_read_tokens: 8,
  total_tokens: 42,
};

const resultEvent = (result: Record<string, unknown>) => ({
  event: "result",
  result,
});

test("agyReplyOf reads the conversation_id, response, and usage of a SUCCESS result, mapping cache_read_tokens to cached_input_tokens", () => {
  const reply = agyReplyOf(
    ndjson([
      { event: "init", conversation_id: "c-1" },
      resultEvent({
        status: "SUCCESS",
        conversation_id: "c-1",
        response: "done",
        usage: RAW_USAGE,
      }),
    ]),
    false,
  );
  assert.deepEqual(reply, {
    session_id: "c-1",
    result: "done",
    structured_output: null,
    usage: { input_tokens: 30, cached_input_tokens: 8, output_tokens: 12 },
  });
});

test("agyReplyOf takes the session_id from the first init event when the result has no conversation_id", () => {
  const reply = agyReplyOf(
    ndjson([
      { event: "init", conversation_id: "c-first" },
      { event: "init", conversation_id: "c-second" },
      resultEvent({ status: "SUCCESS", response: "ok" }),
    ]),
    false,
  ) as Record<string, unknown>;
  assert.equal(reply.session_id, "c-first");
});

test("agyReplyOf returns an error naming agy when neither the result nor an init event has a conversation_id", () => {
  const reply = agyReplyOf(
    ndjson([resultEvent({ status: "SUCCESS", response: "ok" })]),
    false,
  );
  assert(typeof reply === "string");
  assert.match(reply, /agy/);
});

test("agyReplyOf reads the last result event when agy prints more than one", () => {
  const reply = agyReplyOf(
    ndjson([
      { event: "init", conversation_id: "c-1" },
      resultEvent({ status: "ERROR", error: "first" }),
      resultEvent({
        status: "SUCCESS",
        response: "second",
        usage: { input_tokens: 2, output_tokens: 1 },
      }),
    ]),
    false,
  ) as Record<string, unknown>;
  assert.equal(reply.result, "second");
  assert.deepEqual(reply.usage, {
    input_tokens: 2,
    cached_input_tokens: 0,
    output_tokens: 1,
  });
});

test("agyReplyOf returns an error with the status and error of a result whose status is not SUCCESS", () => {
  const reply = agyReplyOf(
    ndjson([
      { event: "init", conversation_id: "c-1" },
      resultEvent({ status: "ERROR", error: "invalid model selection x" }),
    ]),
    false,
  );
  assert(typeof reply === "string");
  assert.match(reply, /agy/);
  assert.match(reply, /ERROR/);
  assert.match(reply, /invalid model selection x/);
  assert.equal(
    typeof agyReplyOf(
      ndjson([resultEvent({ conversation_id: "c-1", response: "no status" })]),
      false,
    ),
    "string",
  );
});

test("agyReplyOf returns an error naming agy when the result event is missing or its result is not an object", () => {
  for (const stdout of [
    ndjson([{ event: "init", conversation_id: "c-1" }]),
    ndjson([
      { event: "init", conversation_id: "c-1" },
      { event: "result", result: "SUCCESS" },
    ]),
    ndjson([
      { event: "init", conversation_id: "c-1" },
      { event: "result", result: [1] },
    ]),
    ndjson([{ event: "init", conversation_id: "c-1" }, { event: "result" }]),
    "",
  ]) {
    const reply = agyReplyOf(stdout, true);
    assert(typeof reply === "string", stdout);
    assert.match(reply, /agy/, stdout);
  }
});

test("agyReplyOf counts a usage key that is missing or not a finite number as 0", () => {
  const reply = agyReplyOf(
    ndjson([
      resultEvent({
        status: "SUCCESS",
        conversation_id: "c-1",
        response: "",
        usage: { input_tokens: Number.POSITIVE_INFINITY, output_tokens: "7" },
      }),
    ]),
    false,
  ) as Record<string, unknown>;
  assert.deepEqual(reply.usage, {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
  });
  const none = agyReplyOf(
    ndjson([resultEvent({ status: "SUCCESS", conversation_id: "c-1" })]),
    false,
  ) as Record<string, unknown>;
  assert.deepEqual(none.usage, {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
  });
  assert.equal(none.result, "");
});

test("without expectSchema, agyReplyOf returns a null structured_output even when the result carries one", () => {
  const reply = agyReplyOf(
    ndjson([
      resultEvent({
        status: "SUCCESS",
        conversation_id: "c-1",
        response: '{"findings":[]}',
        structured_output: { findings: [] },
        json_schema: SCHEMA,
      }),
    ]),
    false,
  ) as Record<string, unknown>;
  assert.equal(reply.structured_output, null);
});

test("with expectSchema, agyReplyOf reads structured_output when the result has a json_schema, and falls back to parsing the response", () => {
  const given = { findings: [{ problem: "p" }] };
  const withSchema = agyReplyOf(
    ndjson([
      resultEvent({
        status: "SUCCESS",
        conversation_id: "c-1",
        response: `${JSON.stringify(given)}\n${JSON.stringify(given)}`,
        structured_output: given,
        json_schema: SCHEMA,
      }),
    ]),
    true,
  ) as Record<string, unknown>;
  assert.deepEqual(withSchema.structured_output, given);
  const parsed = agyReplyOf(
    ndjson([
      resultEvent({
        status: "SUCCESS",
        conversation_id: "c-1",
        response: JSON.stringify(given),
        structured_output: "not an object",
        json_schema: SCHEMA,
      }),
    ]),
    true,
  ) as Record<string, unknown>;
  assert.deepEqual(parsed.structured_output, given);
});

test("with expectSchema, agyReplyOf ignores a structured_output left from an earlier turn when the result has no json_schema", () => {
  const stale = agyReplyOf(
    ndjson([
      resultEvent({
        status: "SUCCESS",
        conversation_id: "c-1",
        response: "prose, not JSON",
        structured_output: { findings: [] },
      }),
    ]),
    true,
  ) as Record<string, unknown>;
  assert.equal(stale.structured_output, null);
  const fromResponse = agyReplyOf(
    ndjson([
      resultEvent({
        status: "SUCCESS",
        conversation_id: "c-1",
        response: '{"findings":[]}',
        structured_output: { findings: [{ problem: "old" }] },
      }),
    ]),
    true,
  ) as Record<string, unknown>;
  assert.deepEqual(fromResponse.structured_output, { findings: [] });
});

const NOT_FOUND = 'conversation "c-gone" not found';

test("agyConversationLost is true only for an unsuccessful, untimed agy run whose stderr or result error says the expected conversation was not found", () => {
  const errorResult = ndjson([
    resultEvent({ status: "ERROR", error: NOT_FOUND }),
  ]);
  assert.equal(
    agyConversationLost(
      outcomeOf({ stdout: errorResult, stderr: `error: ${NOT_FOUND}\n` }),
      "c-gone",
    ),
    true,
  );
  assert.equal(
    agyConversationLost(outcomeOf({ stdout: errorResult }), "c-gone"),
    true,
  );
  assert.equal(
    agyConversationLost(
      outcomeOf({
        stdout: ndjson([
          resultEvent({ status: "ERROR", error: { message: NOT_FOUND } }),
        ]),
      }),
      "c-gone",
    ),
    false,
  );
  assert.equal(
    agyConversationLost(outcomeOf({ stdout: errorResult }), "c-other"),
    false,
  );
  assert.equal(
    agyConversationLost(
      outcomeOf({ stdout: errorResult, timedOut: true, code: null }),
      "c-gone",
    ),
    false,
  );
  assert.equal(
    agyConversationLost(
      outcomeOf({ stdout: errorResult, sessionError: "could not write" }),
      "c-gone",
    ),
    false,
  );
  const succeeded = ndjson([
    resultEvent({
      status: "SUCCESS",
      conversation_id: "c-gone",
      response: "ok",
    }),
  ]);
  assert.equal(
    agyConversationLost(
      outcomeOf({ stdout: succeeded, stderr: `error: ${NOT_FOUND}\n` }),
      "c-gone",
    ),
    false,
  );
  assert.equal(
    agyConversationLost(
      outcomeOf({
        code: 1,
        stdout: succeeded,
        stderr: `error: ${NOT_FOUND}\n`,
      }),
      "c-gone",
    ),
    true,
  );
  assert.equal(
    agyConversationLost(
      outcomeOf({
        stdout: ndjson([
          resultEvent({ status: "ERROR", error: "invalid model selection x" }),
        ]),
        stderr: "error: invalid model selection x\n",
      }),
      "c-gone",
    ),
    false,
  );
});

test("agy rejects a result from another conversation than the saved init", () => {
  const reply = agyReplyOf(
    ndjson([
      { event: "init", conversation_id: "c-first" },
      resultEvent({
        status: "SUCCESS",
        conversation_id: "c-other",
        response: "wrong",
      }),
    ]),
    false,
  );
  assert.equal(typeof reply, "string");
});
