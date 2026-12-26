import {
  assessments,
  verified,
  draft,
  comparison,
  finding,
  rechecked,
} from "./_verification-replies.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { investigationMarker } from "../../_lib/issue.ts";
import {
  CLEAN_RUN,
  checkedPackage,
  type PlannedFixture,
  plannedFixture,
  replayFixture,
  reused,
  assertStopped,
  implementAt,
  prepareVerification,
  assertSucceeded,
  commitToBase,
  fakeGh,
  fakeRounds,
  fixture,
  ISSUE_REPLY,
  rewriteLaunch,
  roundCalls,
  run,
  type Script,
  worktreeOf,
} from "./_launch-fixture.ts";

export function stubBun(f: ReturnType<typeof fixture>, beforeDispatch = "") {
  const script = `#!/bin/sh
${beforeDispatch}
[ "$1" = install ] && exit 0
exec '${process.execPath}' "$@"
`;
  writeFileSync(join(f.bin, "bun"), script, { mode: 0o755 });
  if (!beforeDispatch) writeFileSync(join(f.logs, "fixed-bun"), script);
}

const checkedFixture = reused("verification-with-check", () => {
  const f = fixture();
  stubBun(f);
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

export const verificationRun = (f: PlannedFixture, script: Script) => {
  const { plan } = f;
  fakeRounds(f, { ...CLEAN_RUN, ...script });
  const worktree = worktreeOf(f);
  const resume = (env = {}) => run(f, ["resume", worktree], env);
  const roles = () => roundCalls(f).map((call) => call.role);
  const read = (name: string) => readFileSync(join(worktree, name), "utf8");
  return { f, plan, worktree, start: resume, resume, roles, read };
};

const verificationFixture = replayFixture(
  (check: boolean, body: string, files?: Record<string, string>) =>
    prepareVerification(verificationBase(check, body, files)),
);

export const setup = (
  script: Script,
  check = false,
  body = ISSUE_REPLY.body,
  baseFiles?: Record<string, string>,
) => verificationRun(verificationFixture(check, body, baseFiles), script);

export const freshVerification = (
  script: Script,
  files?: Record<string, string>,
) => {
  const f = plannedFixture(verificationBase(false, ISSUE_REPLY.body, files));
  const start = (env = {}) => run(f, f.plan.next.args, env);
  return { ...verificationRun(f, script), start };
};

export const completedVerification = (script: Script) =>
  replayFixture(() => {
    const { f, start } = freshVerification(script);
    assertSucceeded(start());
    return f;
  });

const beforeRetry = reused(
  "verification-before-retry",
  (baseFiles?: Record<string, string>) => {
    const f = verificationBase(false, ISSUE_REPLY.body, baseFiles);
    prepareVerification(f);
    fakeRounds(f, {
      ...CLEAN_RUN,
      verify: [{ exit: 1 }],
    });
    assertStopped(implementAt(f), "verification-failed");
    return f;
  },
);

export const verificationRetryWorktree = (baseFiles?: Record<string, string>) =>
  worktreeOf(beforeRetry(baseFiles));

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

export const limitRecheck = (
  path: string,
  reason: string,
  failure?: string,
  count = 1,
  evidence = limitEvidence(path),
) => ({
  reply: {
    session_id: "c2",
    result: JSON.stringify({
      reason,
      outsideEvidence: evidence,
      assessments: assessments(count),
      ...(failure && { expectedFailures: { [path]: failure } }),
      findings: [],
    }),
  },
});
