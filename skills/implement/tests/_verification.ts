/// <reference types="node" />
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { investigationMarker } from "../../_lib/issue.ts";
import {
  checkedPackage,
  type PlannedFixture,
  plannedFixture,
  replayFixture,
  replayVerification,
  reused,
  editId,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  commitToBase,
  fakeGh,
  fakeRounds,
  fixture,
  IMPLEMENTED,
  ISSUE_REPLY,
  rewriteLaunch,
  roundCalls,
  run,
  type Script,
  worktreeOf,
} from "./_launch-fixture.ts";

const checkedFixture = reused("verification-with-check", () => {
  const f = fixture();
  writeFileSync(
    join(f.bin, "bun"),
    `#!/bin/sh
[ "$1" = install ] && exit 0
exec '${process.execPath}' "$@"
`,
    { mode: 0o755 },
  );
  commitToBase(f, {
    ...checkedPackage("bun test"),
    "value.ts": "export const allowed = (n:number) => n < 10;",
    "implementation.test.ts":
      'import {test,expect} from "bun:test"; import {allowed} from "./value"; test("below",()=>expect(allowed(9)).toBe(true));',
  });
  return f;
});

const baseFixture = (check: boolean) => (check ? checkedFixture() : fixture());

function verificationBase(
  check: boolean,
  body: string,
  files?: Record<string, string>,
) {
  const f = baseFixture(check);
  if (files) commitToBase(f, files);
  const { title } = ISSUE_REPLY;
  fakeGh(f, {
    ...ISSUE_REPLY,
    body,
    comments: [
      { body: investigationMarker(title, body) + "\nwrong hypothesis" },
    ],
  });
  return f;
}

const scripted = (f: PlannedFixture, script: Script, prepared = false) => {
  const { plan } = f;
  fakeRounds(f, { ...CLEAN_REVIEWS, implement: [IMPLEMENTED], ...script });
  const worktree = worktreeOf(f);
  const start = (env = {}) =>
    run(
      f,
      prepared ? ["resume", worktree] : (plan.next as { args: string[] }).args,
      env,
    );
  const resume = () => run(f, ["resume", worktree]);
  const roles = () => roundCalls(f).map((call) => call.role);
  const read = (name: string) => readFileSync(join(worktree, name), "utf8");
  return { f, plan, worktree, start, resume, roles, read };
};

export const setup = (
  script: Script,
  check = false,
  body = ISSUE_REPLY.body,
  baseFiles?: Record<string, string>,
) =>
  scripted(
    replayVerification([check, body, baseFiles], () =>
      verificationBase(check, body, baseFiles),
    ),
    script,
    true,
  );

export const freshVerification = (
  script: Script,
  files?: Record<string, string>,
) =>
  scripted(
    plannedFixture(verificationBase(false, ISSUE_REPLY.body, files)),
    script,
  );

export const completedVerification = (script: Script) =>
  replayFixture(() => {
    const { f, start } = freshVerification(script);
    assertSucceeded(start());
    return f;
  });

const beforeRetry = reused(
  "verification-before-retry",
  (baseFiles?: Record<string, string>) => {
    const { f, start } = freshVerification(
      { verify: [{ exit: 1 }] },
      baseFiles,
    );
    assertStopped(start(), "verification-failed");
    return f;
  },
);

export const verificationRetryWorktree = (baseFiles?: Record<string, string>) =>
  worktreeOf(beforeRetry(baseFiles));

export const verified = {
  session_id: "v",
  result: JSON.stringify({ expected: "allow ten", findings: [] }),
};
export const finding = (kind: string, example: string, paths?: string[]) => ({
  kind,
  clause: "same agreement",
  example,
  reason: "distinguish outcomes",
  remaining: "review the input",
  paths,
  targets:
    kind === "test"
      ? paths?.map((path) => ({
          path,
          name: example,
          id: editId(path, "wrong"),
        }))
      : undefined,
});
export const draft = (
  session_id: string,
  expected: string,
  findings: unknown[] = [],
) => ({ session_id, result: JSON.stringify({ expected, findings }) });
export const comparison = (session_id: string, ...findings: unknown[]) => ({
  reply: {
    session_id,
    result: JSON.stringify({
      reason: "checked the gap against the assertion",
      findings,
    }),
  },
});
export const assessments = (count = 1, remaining = 0) =>
  Array.from({ length: count }, (_, id) => ({
    id,
    clause: "same agreement",
    input: "reported case " + id,
    expected: "agreed outcome",
    evidence: "checked the corrected case against the agreement",
    ...(remaining
      ? { findings: [Math.min(id, remaining - 1)] }
      : { resolution: "the corrected assertion covers the case" }),
  }));
export const rechecked = (
  session_id: string,
  count = 1,
  ...findings: unknown[]
) => ({
  reply: {
    session_id,
    result: JSON.stringify({
      reason: "checked the gap against the assertion",
      findings,
      assessments: assessments(count, findings.length),
    }),
  },
});
export const resolved = (
  session_id: string,
  input: string,
  expected: string,
) => ({
  reply: {
    session_id,
    result: JSON.stringify({
      reason: expected,
      findings: [],
      assessments: [
        {
          id: 0,
          clause: "same agreement",
          input,
          expected,
          evidence: "checked the corrected assertion",
          resolution: expected,
        },
      ],
    }),
  },
});
export const summary = finding(
  "summary",
  "only the agreement must be continuous",
);
export const twoCorrections = (
  first: string,
  second: string,
  objections: unknown[] = [],
) =>
  setup(
    {
      verify: [
        {
          files: { "a.test.ts": "wrong", "b.test.ts": "wrong" },
          reply: verified,
        },
        {
          files: { "a.test.ts": first, "b.test.ts": second },
          reply: draft("v2", "fixed"),
        },
      ],
      compare: [
        comparison("c", finding("test", "both", ["a.test.ts", "b.test.ts"])),
        rechecked("c2", 1, ...objections),
      ],
    },
    true,
  );

export const passing = 'import test from "node:test";test("check",()=>{});';
export const legacyMatch = (f: ReturnType<typeof fixture>) =>
  rewriteLaunch(f, (stored) => {
    const { issue_digest, base, dir, session_id, expected, paths, patch } =
      stored.verification as Record<string, unknown>;
    return {
      ...stored,
      verification: {
        issue_digest,
        base,
        dir,
        session_id,
        expected,
        paths,
        patch,
      },
    };
  });

export const boundary =
  'import {test,expect} from "bun:test"; import {limit} from "./value"; test("limit",()=>expect(limit).toBe(10));';
export const limitSource =
  "export const limit = 10; export const allowed = (n:number) => n <= limit;";
export const numbersPath = "numbers.test.ts";

export const limitEvidence = (path: string) =>
  [1, 2].map((attempt) => ({
    id: `${path}#${attempt}.1`,
    clause: "provide limit",
    baseApi: "value.ts exports only allowed",
    site: "limit is unavailable at import or registration",
  }));
