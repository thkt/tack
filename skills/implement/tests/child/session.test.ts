import assert from "node:assert/strict";
import { test } from "node:test";
import { agyChild } from "../../scripts/child/agy.ts";
import { claudeChild } from "../../scripts/child/claude.ts";
import { codexChild } from "../../scripts/child/codex.ts";
import { childResult, decodeTurn } from "../../scripts/child/session.ts";
import { childRun, ndjson, outcomeOf } from "./_session-fixture.ts";

const providers = [
  {
    adapter: claudeChild,
    missing: "No conversation found with session ID: target",
    stdout: JSON.stringify({
      type: "result",
      session_id: "target",
      result: "ok",
    }),
  },
  {
    adapter: codexChild,
    missing: "no rollout found for thread id target",
    stdout: ndjson([
      { type: "thread.started", thread_id: "target" },
      { type: "item.completed", item: { type: "agent_message", text: "ok" } },
      { type: "turn.completed" },
    ]),
  },
  {
    adapter: agyChild,
    missing: 'conversation "target" not found',
    stdout: ndjson([
      {
        event: "result",
        result: {
          status: "SUCCESS",
          conversation_id: "target",
          response: "ok",
        },
      },
    ]),
  },
];

for (const { adapter, missing, stdout } of providers) {
  test(`${adapter.command} allows a fresh start only for the missing resumed session`, () => {
    const run = childRun({ resume: "target" });
    const failure = { code: 1, stderr: "error: " + missing + "\n" };
    assert.equal(
      decodeTurn(adapter, outcomeOf(failure), run).sessionLost,
      true,
    );
    for (const extra of [
      { timedOut: true },
      { code: null },
      { code: 0, stdout },
      { stderr: missing.replace("target", "target-other") },
      { sessionError: "disk full" },
      { launchFailed: true },
    ]) {
      const outcome = outcomeOf({ ...failure, ...extra });
      assert.equal(
        decodeTurn(adapter, outcome, run).sessionLost,
        false,
        JSON.stringify(extra),
      );
    }
  });

  test(`${adapter.command} accepts a new id only when forking a resumed session`, () => {
    const outcome = outcomeOf({ stdout });
    const resume = (id: string, fork = false) =>
      decodeTurn(adapter, outcome, childRun({ resume: id, fork })).parsed;
    const reply = resume("target");
    assert(typeof reply !== "string");
    assert.equal(reply.session_id, "target");
    assert.equal(reply.result, "ok");
    assert.equal(
      resume("other"),
      adapter.command + " returned a different session on resume.",
    );
    assert.deepEqual(resume("other", true), reply);
  });
}

test("process failures take precedence over a complete reply and preserve the recovery reason", () => {
  const { adapter, stdout } = providers[0];
  const run = childRun({});
  for (const [exit, failure] of [
    [{ code: -1, launchFailed: true }, { reason: "launch" }],
    [{ code: null, timedOut: true }, { reason: "timeout" }],
    [{ code: null }, { reason: "interrupt" }],
    [{ code: 7 }, { reason: "exit", code: 7 }],
  ] as const) {
    const outcome = outcomeOf({ stdout, ...exit });
    const turn = decodeTurn(adapter, outcome, run);
    const result = childResult(outcome, turn, adapter.command, run.timeoutMs);
    assert.deepEqual(result.failure, failure);
    assert.equal(typeof result.reply, "string");
  }
});
