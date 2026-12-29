import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import test from "node:test";
import {
  assertStopped,
  assertSucceeded,
  type Fixture,
  git,
  implementAt,
  implementRecordOf,
  launchRecord,
  repair,
  rewriteLaunch,
  run,
  runLaunch,
  type StepOutput,
  worktreeOf,
} from "../../fixtures/launcher.ts";
import { logLines, providerCalls, type Usage } from "../../fixtures/command.ts";
import { skipIfPsUnavailable } from "../fixture.ts";

type Provider = "agy" | "codex";

interface Stored extends Record<string, unknown> {
  provider: string;
  implement: Record<string, unknown>;
  thread_usage: Record<string, Usage>;
  reviews: Record<string, Record<string, unknown>>[];
  repairs: Record<string, unknown>[];
  continues: Record<string, unknown>[];
  rereads: Record<string, unknown>[];
}

export const storedOf = (f: Fixture) => launchRecord(worktreeOf(f)) as Stored;

export const report = {
  outside: "実装済み",
  cannot_reach: "なし",
  better_approach: "別案",
  capture_required: false,
};

export function checkReport(f: Fixture, provider: Provider) {
  const out = assertSucceeded(implementAt(f, { provider }));
  assert.equal(out.result, report.outside);
  const stored = implementRecordOf(f);
  assert.equal(stored.reply, report.outside);
  assert.deepEqual(stored.report, report);
}

export function checkUsageDrop(
  f: Fixture,
  provider: Provider,
  session: string,
) {
  rewriteLaunch(f, (stored) => {
    (stored.thread_usage as Record<string, Usage>)[session].output_tokens =
      1_000_000;
    return stored;
  });
  const out = assertSucceeded(repair(f));
  const resumed = providerCalls(f, provider).find(
    ({ role }) => role === "resume",
  );
  assert.ok(resumed);
  assert.deepEqual(out.usage, { ...resumed.own, output_tokens: 0 });
}

export function retryCommit(f: Fixture, provider: Provider) {
  const hook = git(
    worktreeOf(f),
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "hooks/pre-commit",
  );
  writeFileSync(hook, "#!/bin/sh\necho rejected by the hook >&2\nexit 1\n", {
    mode: 0o755,
  });
  const first = assertStopped(runLaunch(f), "commit-failed") as StepOutput;
  assert.deepEqual(
    first.steps.map(({ action }) => action),
    ["reread", "review"],
  );
  assert.equal(storedOf(f).rereads.length, 1);
  const calls = providerCalls(f, provider);
  const resumes = calls.filter(({ role }) => role === "resume");
  assert.equal(resumes.length, 1);
  rmSync(hook);
  const second = assertSucceeded(runLaunch(f)) as StepOutput;
  assert.deepEqual(second.steps, []);
  assert.deepEqual(providerCalls(f, provider), calls);
  const stored = storedOf(f);
  assert.equal(stored.rereads.length, 1);
  assert.deepEqual(stored.rereads[0].usage, resumes[0].own);
  assert.ok(!("thread_usage" in stored.rereads[0]));
  return { usage: stored.thread_usage, original: resumes[0], calls };
}

export function checkMismatch(
  f: Fixture,
  recorded: Provider,
  provider: "claude" | "codex",
) {
  for (const action of [
    "implement",
    "review",
    "repair",
    "reread",
    "continue",
    "run",
  ] as const) {
    const out = assertStopped(
      run(f, { action, worktree: worktreeOf(f), provider }),
      "provider-mismatch",
    );
    assert.ok(String(out.detail).includes(recorded), action);
    assert.ok(String(out.detail).includes(provider), action);
    if (action === "run") assert.equal(out.provider, recorded);
  }
  for (const name of ["claude", "codex", "agy"])
    assert.deepEqual(logLines(f, name + "-calls"), []);
}

export function testChildExit(
  name: string,
  check: (grandchild: boolean) => Promise<void>,
) {
  for (const grandchild of [false, true]) {
    test(
      grandchild ? `${name} and its detached grandchild ends` : name,
      { timeout: 60_000 },
      async (context) => {
        if (grandchild && skipIfPsUnavailable(context)) return;
        await check(grandchild);
      },
    );
  }
}
