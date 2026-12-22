import assert from "node:assert/strict";
import {
  assertStopped,
  checkedPackage,
  type PlannedFixture,
  plannedFixture,
  replayFixture,
  replayStart,
  reused,
  editId,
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
  writeCommand,
  prepare,
} from "./_launch-fixture.ts";
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { investigationMarker } from "../../_lib/issue.ts";

const checkedFixture = reused("verification-with-check", () => {
  const f = fixture();
  writeCommand(
    join(f.bin, "bun"),
    `#!/bin/sh
[ "$1" = install ] && exit 0
exec '${process.execPath}' "$@"
`,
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

export function verificationBase(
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

const scripted = (f: PlannedFixture, script: Script) => {
  const { plan } = f;
  fakeRounds(f, { ...CLEAN_REVIEWS, implement: [IMPLEMENTED], ...script });
  const worktree = worktreeOf(f);
  const start = (env = {}) =>
    run(f, (plan.next as { args: string[] }).args, env);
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
    replayStart(["verification", check, body, baseFiles], () =>
      verificationBase(check, body, baseFiles),
    ),
    script,
  );

const fresh = (script: Script, files?: Record<string, string>) =>
  scripted(
    plannedFixture(verificationBase(false, ISSUE_REPLY.body, files)),
    script,
  );

export const completedVerification = (script: Script) =>
  replayFixture(() => {
    const { f, start } = fresh(script);
    assertSucceeded(start());
    return f;
  });

export const awaitingJudgment = reused(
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

export const verificationRetryWorktree = (baseFiles?: Record<string, string>) =>
  worktreeOf(awaitingJudgment(false, ISSUE_REPLY.body, baseFiles));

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
export const correctionPair = (
  first: string,
  second: string,
  objections: unknown[] = [],
): [Script, boolean] => [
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
];
export const twoCorrections = (...args: Parameters<typeof correctionPair>) =>
  setup(...correctionPair(...args));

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

export const scenario = (mode: string, style: string) => {
  const imports =
    style === "expect"
      ? ""
      : style === "strict"
        ? 'import {strict as assert} from "node:assert";'
        : 'const assert=require("node:assert");';
  const equal = (input: string, wanted: string) =>
    style === "expect"
      ? `expect(${input}).toBe(${wanted})`
      : `assert.equal(${input},${wanted})`;
  const path = "cross.test.ts";
  const partial = mode.startsWith("partial") || mode === "product removed";
  const repair = [
    "target",
    "partial target",
    "partial kept",
    "repair returns",
  ].includes(mode);
  const addition = mode === "partial addition" || mode === "partial kept";
  const boundary = addition || mode === "base failure";
  const conflict = mode.startsWith("partial conflict");
  const branch = 'test("branch",()=>expect(1).toBe(1));';
  const skipped = [
    "partial conflict returns",
    "base failure",
    "partial addition",
    "product throws",
    "repair returns",
  ].includes(mode);
  const base =
    'import invariant from "node:assert"; export const allowed=(n:number)=>{' +
    (mode === "product removed" ? "invariant(n);" : "") +
    "return n<10;}; export const parse=(s:string)=>{" +
    (mode === "product throws"
      ? "invariant(s);"
      : 'if(!s)throw Error("empty");') +
    "return Number(s)};";
  const fixed = `export const allowed=(n:number)=>n<=${skipped ? 11 : 10}; export const limit=()=>10; export const parse=Number;`;
  const broken =
    mode === "partial kept"
      ? fixed.replace("n<=10", 'n===9 ? (()=>{throw Error("bug")})() : n<=10')
      : fixed
          .replace("n<=11", "n<=10")
          .replace("parse=Number", 'parse=()=>{throw Error("empty")}');
  const before = boundary
    ? equal("value.allowed(10)", "false")
    : equal('value.parse("1")', "2");
  const after = boundary
    ? equal("value.allowed(10)", "true")
    : equal('value.parse("")', "0");
  const header = `import {test,describe,expect} from "bun:test"; import * as value from "./value";${imports}
test("ordinary",()=>${equal("value.allowed(9)", "true")});\n`;
  const check = (expr: string) =>
    `test("target",()=>{if(value.allowed(11))return;${expr};});\n`;
  const original = header + (addition ? "" : check(before));
  const corrected =
    header +
    check(after) +
    (partial
      ? `describe("new",()=>{const limit=value.limit();test("limit",()=>${equal("limit", "10")});});`
      : "");
  const findings = [
    ...(addition
      ? []
      : [
          {
            ...finding("test", "target", [path]),
            targets: [
              { path, name: "target", id: editId(path, original, before) },
            ],
          },
        ]),
    ...(partial ? [finding("coverage", "limit", [path])] : []),
  ];
  const args: Parameters<typeof setup> = [
    {
      verify: [
        { files: { [path]: original }, reply: verified },
        { files: { [path]: corrected }, reply: draft("v2", "corrected") },
      ],
      compare: [
        comparison("c", ...findings),
        {
          reply: {
            session_id: "c2",
            result: JSON.stringify({
              reason: "base",
              outsideEvidence: partial ? limitEvidence(path) : [],
              assessments: assessments(findings.length),
              findings: [],
              expectedFailures: { [path]: "base lacks agreed behavior" },
            }),
          },
        },
      ],
      implement: [
        {
          ...IMPLEMENTED,
          files: {
            "value.ts": repair ? broken : fixed,
            ...(conflict && {
              [path]: 'import {test,expect} from "bun:test";' + branch,
            }),
          },
        },
      ],
      ...(conflict && {
        resolve: [{ files: { [path]: corrected + "\n" + branch } }],
      }),
      continue: [{ ...IMPLEMENTED, files: { "value.ts": fixed } }],
    },
    true,
    ISSUE_REPLY.body,
    { "value.ts": base },
  ];
  return { args, partial, repair, skipped };
};

export const reject = (result: ReturnType<typeof assertStopped>) =>
  assert.match(String(result.detail), /Missing, duplicate or unexecuted/);
