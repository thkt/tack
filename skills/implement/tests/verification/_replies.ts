import { editId } from "../fixtures/_launch-fixture.ts";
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
  changes?: Record<string, { replace?: string[]; append?: string }>,
) => ({ session_id, result: JSON.stringify({ expected, findings, changes }) });
export const verified = draft("v", "allow ten");
export const comparisonWithReason = (
  session_id: string,
  reason: string,
  findings: unknown[] = [],
) => ({
  reply: { session_id, result: JSON.stringify({ reason, findings }) },
});
export const comparison = (session_id: string, ...findings: unknown[]) =>
  comparisonWithReason(
    session_id,
    "checked the gap against the assertion",
    findings,
  );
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

export const limitPath = "limit.test.ts";
export const ordinaryLimit =
  'import {describe,test,expect} from "bun:test"; import * as value from "./value";\ntest("ordinary",()=>expect(value.allowed(9)).toBe(true));\n';
export const limitSuite =
  'describe("new API",()=>{const limit=value.limit();test("limit",()=>expect(limit).toBe(10));});';
export const limitCoverage = comparison(
  "c",
  finding("coverage", "limit", [limitPath]),
);

export const casesSource = `import {test, expect} from "bun:test";
test("one",()=>{
  expect(1).toBe(1);
});
test("two",()=>expect(2).toBe(1));
`;
export const addedCase = 'test("three",()=>expect(3).toBe(3));\n';

export const fixedTwo = casesSource.replace(
  "expect(2).toBe(1)",
  "expect(2).toBe(2)",
);
