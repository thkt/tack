import {
  callsFor,
  ndjson,
  outcomeOf,
  type ChildOverrides,
  checkSessionId,
  childRun,
  checkSessionCleanup,
  checkSessionStop,
} from "./_session-fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { codexChild } from "../../scripts/child/codex.ts";

checkSessionCleanup();

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["findings"],
  properties: { findings: { type: "array" } },
};
const invoke = callsFor("codex");

const COMMON = [
  "-c",
  'approval_policy="never"',
  "-c",
  'shell_environment_policy.inherit="core"',
];

const schemaFileOf = (argv: string[]): string =>
  argv[argv.indexOf("--output-schema") + 1];

function cacheArgs(argv: string[]) {
  const key = "shell_environment_policy.set.BUN_INSTALL_CACHE_DIR=";
  const entry = argv.find((arg) => arg.startsWith(key));
  assert.ok(entry);
  const path = JSON.parse(entry.slice(key.length));
  assert.ok(!existsSync(path));
  return ["-c", entry];
}

async function callOf(extra: ChildOverrides) {
  const { argv: given } = await invoke({
    ...extra,
    model: "gpt-5.5",
    effort: "high",
  });
  const at = given.indexOf("-m");
  assert.deepEqual(given.slice(at, at + 4), [
    "-m",
    "gpt-5.5",
    "-c",
    'model_reasoning_effort="high"',
  ]);
  assert.equal(given.at(-1), "-");
  for (const setting of [
    'approval_policy="never"',
    'shell_environment_policy.inherit="core"',
  ]) {
    assert.equal(given[given.indexOf(setting) - 1], "-c", setting);
  }
  return invoke(extra);
}

test("report schemas preserve implementation access on initial and resumed turns", async () => {
  for (const resume of [undefined, "worker"]) {
    const call = await invoke({ schema: SCHEMA, writeReport: true, resume });
    cacheArgs(call.argv);
    assert.deepEqual(call.schema, SCHEMA);
    assert.ok(
      call.argv.includes(
        resume ? 'sandbox_mode="workspace-write"' : "workspace-write",
      ),
    );
    assert.ok(!existsSync(schemaFileOf(call.argv)));
  }
});

test("a new implementing session runs codex exec --json -s workspace-write -C <cwd>, the common settings, and - with the prompt on stdin in cwd", async () => {
  const call = await callOf({});
  assert.deepEqual(call.argv, [
    "exec",
    "--json",
    "-s",
    "workspace-write",
    "-C",
    call.dir,
    ...cacheArgs(call.argv),
    ...COMMON,
    "-",
  ]);
  assert.equal(call.stdin, "the prompt");
  assert.equal(call.cwd, call.dir);
});

test("a resumed implementing session runs codex exec -C <cwd> resume <id> --json with sandbox_mode workspace-write, the common settings, and -", async () => {
  const call = await callOf({ resume: "t-impl" });
  assert.deepEqual(call.argv, [
    "exec",
    "-C",
    call.dir,
    "resume",
    "t-impl",
    "--json",
    "-c",
    'sandbox_mode="workspace-write"',
    ...cacheArgs(call.argv),
    ...COMMON,
    "-",
  ]);
  assert.equal(call.cwd, call.dir);
});

test("the self review runs codex exec -C <cwd> fork <id> --json --output-schema <file> with sandbox_mode read-only, and the file holds the schema", async () => {
  const call = await callOf({ resume: "t-impl", fork: true, schema: SCHEMA });
  assert.deepEqual(call.argv, [
    "exec",
    "-C",
    call.dir,
    "fork",
    "t-impl",
    "--json",
    "--output-schema",
    schemaFileOf(call.argv),
    "-c",
    'sandbox_mode="read-only"',
    ...COMMON,
    "-",
  ]);
  assert.deepEqual(call.schema, SCHEMA);
  assert.ok(
    !schemaFileOf(call.argv).startsWith(call.dir),
    "the schema file is outside the working directory",
  );
  assert.ok(
    !existsSync(schemaFileOf(call.argv)),
    "the schema file is removed after the child ends",
  );
});

test("the independent review runs codex exec --json -s read-only -C <cwd> --output-schema <file>, the common settings, and -", async () => {
  const call = await callOf({ schema: SCHEMA });
  assert.deepEqual(call.argv, [
    "exec",
    "--json",
    "-s",
    "read-only",
    "-C",
    call.dir,
    "--output-schema",
    schemaFileOf(call.argv),
    ...COMMON,
    "-",
  ]);
  assert.deepEqual(call.schema, SCHEMA);
});

test("asking a review again runs codex exec -C <cwd> resume <review id> --json --output-schema <file> with sandbox_mode read-only", async () => {
  const call = await callOf({ resume: "t-review", schema: SCHEMA });
  assert.deepEqual(call.argv, [
    "exec",
    "-C",
    call.dir,
    "resume",
    "t-review",
    "--json",
    "--output-schema",
    schemaFileOf(call.argv),
    "-c",
    'sandbox_mode="read-only"',
    ...COMMON,
    "-",
  ]);
});

test("runCodexOnce calls onSession once with the thread_id of thread.started while the child is still running", () =>
  checkSessionId(
    "codex",
    [{ type: "thread.started", thread_id: "t-9" }],
    { type: "thread.started", thread_id: "t-other" },
    "t-9",
  ));

test(
  "a codex timeout ends its detached grandchild",
  { timeout: 20_000 },
  (context) => checkSessionStop(context, "codex", "timeout"),
);

test("codex keeps the session and final reply across malformed JSONL rows", () => {
  for (const noise of ["broken", ""]) {
    const stdout = [
      '{"type":"thread.started","thread_id":"t-1"}',
      noise,
      '{"type":"thread.started","thread_id":"t-2"}',
      '{"type":"item.completed","item":{"type":"agent_message","text":"完了"}}',
      '{"type":"turn.completed"}',
      '{"type":"item.completed",',
      '"item":{"type":"agent_message","text":"partial"}}',
    ].join("\n");
    const { parsed } = codexChild.decode(outcomeOf({ stdout }), childRun({}));
    assert(typeof parsed !== "string");
    assert.equal(parsed.session_id, "t-1");
    assert.equal(parsed.result, "完了");
  }
});

test("when one codex exec prints turn.completed twice, the reply usage is the usage of the second", () => {
  const first = { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 };
  const second = { input_tokens: 25, cached_input_tokens: 9, output_tokens: 7 };
  const stdout = [
    { type: "thread.started", thread_id: "t-1" },
    { type: "turn.completed", usage: first },
    { type: "turn.completed", usage: second },
  ]
    .map((event) => JSON.stringify(event))
    .join("\n");
  const { parsed, event } = codexChild.decode(
    outcomeOf({ stdout }),
    childRun({}),
  );
  assert(typeof parsed !== "string");
  assert.deepEqual(parsed.usage, second);
  assert.deepEqual(event?.usage, second);
});

test("codex takes messages only from the last completed turn", () => {
  const message = (text: string) => ({
    type: "item.completed",
    item: { type: "agent_message", text },
  });
  const completed = { type: "turn.completed" };
  const start = { type: "turn.started" };
  for (const [tail, expected] of [
    [[start, message("unfinished")], "done"],
    [[start, completed], ""],
  ] as const) {
    const stdout = ndjson([
      { type: "thread.started", thread_id: "t" },
      start,
      message("done"),
      completed,
      ...tail,
    ]);
    const { parsed } = codexChild.decode(outcomeOf({ stdout }), childRun({}));
    assert(typeof parsed !== "string");
    assert.equal(parsed.result, expected);
  }
});
