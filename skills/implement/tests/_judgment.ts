/// <reference types="node" />
import type { SpawnSyncReturns } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { treeHash } from "../../_lib/gate_record.ts";
import { integrateCopy } from "../scripts/integration.ts";
import {
  preparedAt,
  type Problem,
  stopped,
  writeLaunch,
} from "../scripts/launch-state.ts";
import { type Ask, verify } from "../scripts/verification.ts";
import {
  assertSucceeded,
  DEFAULT_CHECKS,
  type Fixture,
  ISSUE_REPLY,
  launchEnv,
  launchRecord,
  prepare,
  reused,
  rewriteLaunch,
  type Script,
  type Turn,
  worktreeOf,
} from "./_launch-fixture.ts";
import { verificationBase } from "./_verification.ts";

const awaitingJudgment = reused(
  "awaiting-judgment",
  (check: boolean, body: string, files?: Record<string, string>) => {
    const f = verificationBase(check, body, files);
    assertSucceeded(prepare(f));
    rewriteLaunch(f, (stored) => ({
      ...stored,
      verification: { body, base: stored.base },
    }));
    return f;
  },
);

async function withLaunchEnv<T>(f: Fixture, act: () => Promise<T>): Promise<T> {
  const saved = { ...process.env };
  const replace = (env: NodeJS.ProcessEnv) => {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, env);
  };
  replace(launchEnv(f, {}, false));
  try {
    return await act();
  } finally {
    replace(saved);
  }
}

interface MappingInput {
  body: string;
  implementation: string;
  required: string[];
  correctedCases?: Record<string, string[]>;
  runs: {
    reductions: { id: string }[];
    independent: { cases: { failed: boolean }[] }[];
    joined: { cases: { failed: boolean }[] }[];
  };
  references: { joined: { file: string } };
  checks: { ticket: string }[];
  failure?: { ticket: string; cases: Record<string, unknown>[] };
}
type MapTests = (
  input: MappingInput,
  mapped: () => ReturnType<typeof mappingReply>,
) => object | undefined;

export const measuringWith =
  (source: string, judgment: () => object | undefined): MapTests =>
  ({ failure, checks }, mapped) => {
    if (failure) {
      const verdict = judgment();
      return verdict && { ticket: failure.ticket, ...verdict };
    }
    const probes = checks.map(({ ticket }) => ({ ticket, source }));
    return { ...mapped(), probes };
  };

function mappingReply(data: MappingInput, dir: string) {
  const effective = !data.implementation.includes(
    "export const check = () => {};",
  );
  const targets = data.required.flatMap((path) => {
    const source = readFileSync(join(dir, path), "utf8");
    const names =
      data.correctedCases?.[path] ??
      Array.from(source.matchAll(/(?:test|check)\(["']([^"']+)/g), (m) => m[1]);
    return names.map((name) => ({
      path,
      name,
      input: "fixture",
      expected: "fixture",
      clause: data.body,
    }));
  });
  const reductionReviews = data.runs.reductions.map(({ id }) => ({
    id,
    verdict: "preserved",
    beforeInput: "[1,2,2]",
    afterInput: "[1,2]",
    evidence: "Each element remains checked and length is still asserted",
  }));
  return {
    targets,
    reductionReviews,
    effective,
    evidence: "fixture",
    findings: [],
  };
}

const outcomeOf = (problem: Problem | null): SpawnSyncReturns<string> => {
  const result = problem ? stopped("resume", problem) : { ok: true };
  const stdout = JSON.stringify(result) + "\n";
  return {
    pid: process.pid,
    status: problem ? 1 : 0,
    signal: null,
    stdout,
    stderr: "",
    output: [null, stdout, ""],
  };
};

export function judged(
  given: Script,
  check = false,
  body = ISSUE_REPLY.body,
  baseFiles?: Record<string, string>,
  mapTests: MapTests = (_input, mapped) => mapped(),
) {
  const f = awaitingJudgment(check, body, baseFiles);
  const worktree = worktreeOf(f);
  const script = { ...DEFAULT_CHECKS, ...given };
  const calls: { role: "verify" | "compare"; prompt: string }[] = [];
  const mappings: MappingInput[] = [];
  const write = (dir: string, turn: Turn | undefined) => {
    for (const [name, content] of Object.entries(turn?.files ?? {}))
      writeFileSync(join(dir, name), content);
  };
  const ask = async (
    ...[dir, prompt, role]: Parameters<Ask>
  ): ReturnType<Ask> => {
    if (role === "mapping") {
      const data: MappingInput = JSON.parse(prompt.split("\n").at(-1)!);
      mappings.push(data);
      const result = mapTests(data, () => mappingReply(data, dir));
      return result
        ? {
            session_id: data.failure ? "judge" : "mapper",
            result: JSON.stringify(result),
          }
        : { reason: "exit", code: 1, detail: "No mapping." };
    }
    if (role === "resolve") {
      const files = script.resolve?.[0]?.files;
      return files
        ? {
            session_id: "resolver",
            result: JSON.stringify({ files, findings: [] }),
          }
        : { reason: "exit", code: 1, detail: "No resolution." };
    }
    const kind = ["draft", "correction"].includes(role) ? "verify" : "compare";
    const turn =
      script[kind]?.[calls.filter(({ role }) => role === kind).length];
    calls.push({ role: kind, prompt });
    write(dir, turn);
    if (!turn?.reply || typeof turn.reply === "string")
      return { reason: "exit", code: turn?.exit ?? 1, detail: "No reply." };
    return {
      session_id: String(turn.reply.session_id),
      result: turn.reply.result,
    };
  };
  const deliver = (turn: Turn | undefined) => {
    write(worktree, turn);
    const prepared = preparedAt(worktree)!;
    const tree = treeHash(worktree)!;
    Object.assign(prepared.stored, {
      provider: "claude",
      implement: { session_id: "s-1", tree },
      delivered_implementation: tree,
    });
    writeLaunch(prepared.launchPath, prepared.stored);
  };
  const integrate = async (action?: string) =>
    outcomeOf(
      await withLaunchEnv(f, () =>
        integrateCopy(preparedAt(worktree)!, "s-1", ask, () => null, action),
      ),
    );
  const resume = async () => {
    const problem = await withLaunchEnv(f, () =>
      verify(preparedAt(worktree)!, body, ask),
    );
    return problem ? outcomeOf(problem) : integrate();
  };
  const start = () => {
    deliver(script.implement?.[0]);
    return resume();
  };
  const repair = () => {
    write(worktree, script.continue?.[0]);
    return integrate("continue");
  };
  const integration = () =>
    launchRecord(worktree).integration as
      | {
          outcome: string;
          files: { path: string; cases: { name: string }[] }[];
        }
      | undefined;
  const read = (name: string) => readFileSync(join(worktree, name), "utf8");
  return {
    f,
    worktree,
    start,
    resume,
    repair,
    integration,
    read,
    mappings,
    roles: () => calls.map(({ role }) => role),
    prompts: (role: string) =>
      calls.filter((call) => call.role === role).map(({ prompt }) => prompt),
  };
}
