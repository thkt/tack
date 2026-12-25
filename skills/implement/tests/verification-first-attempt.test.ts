/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import {
  replayFixture,
  useLaunchFixture,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  assertNoReview,
} from "./_launch-fixture.ts";
import {
  assessments,
  verified,
  finding,
  draft,
  limitPath,
  ordinaryLimit,
  limitSuite,
  limitCoverage,
} from "./_verification-replies.ts";
import { limitRecheck, limitEvidence, setup } from "./_verification.ts";

useLaunchFixture();
const withLimit = {
  ...IMPLEMENTED,
  files: {
    "value.ts": "export const allowed=()=>true; export const limit=()=>10;",
  },
};
const firstAttempt = replayFixture(() => {
  const source =
    ordinaryLimit +
    `
const mode = value.limit ? process.env.JOINED_CASE : process.env.RETRY ? "missing" : "initial";
const check = mode === "skipped" ? test.skip : test;
if (mode !== "missing" && mode !== "renamed")
  check("first",()=>{if(mode!=="empty") expect(true).toBe(true)});
if (mode === "renamed" || mode === "duplicate")
  test(mode === "renamed" ? "other" : "first",()=>expect(true).toBe(true));
if (mode === "residual") describe("bad",()=>{throw Error("broken")});
` +
    limitSuite;
  const { start, resume, roles, f } = setup(
    {
      verify: [
        { files: { [limitPath]: ordinaryLimit }, reply: verified },
        { files: { [limitPath]: source }, reply: draft("v2", "limit") },
      ],
      compare: [limitCoverage, limitRecheck(limitPath, "limit absent")],
      implement: [withLimit],
    },
    true,
    "Add limit() returning 10.",
  );
  assertStopped(start(), "verification-technical");
  return { ...f, resume, roles };
});
for (const mode of [
  "missing",
  "renamed",
  "duplicate",
  "skipped",
  "empty",
  "residual",
  "preserved",
]) {
  test("joined case seen only on first attempt: " + mode, () => {
    const { resume, roles } = firstAttempt();
    const result = resume({ RETRY: "1", JOINED_CASE: mode });
    if (mode === "preserved") {
      assertSucceeded(result);
      return;
    }
    const stop = assertStopped(result, "verification-technical");
    assert.match(
      String(stop.detail),
      mode === "residual"
        ? /Unhandled error/
        : /Missing, duplicate or unexecuted/,
    );
    assertNoReview(roles());
  });
}

for (const mode of ["error", "assertion", "unexplained", "explained"]) {
  test("a clean retry retains the first " + mode + " observation", () => {
    const first =
      mode === "error"
        ? 'if(!process.env.RETRY)throw Error("broken fixture");'
        : (mode === "assertion"
            ? 'if(!process.env.RETRY)test("ten",()=>expect(value.allowed(10)).toBe(true));'
            : "") +
          "if(!process.env.RETRY || value.limit)" +
          limitSuite;
    const { start, resume, roles } = setup(
      {
        verify: [
          { files: { [limitPath]: ordinaryLimit }, reply: verified },
          {
            files: {
              [limitPath]:
                ordinaryLimit +
                first +
                '\ntest("added",()=>expect(1).toBe(1));',
            },
            reply: draft("v2", "limit"),
          },
        ],
        compare: [
          limitCoverage,
          {
            reply: {
              session_id: "c2",
              result: JSON.stringify({
                reason: "base lacks limit",
                assessments: assessments(),
                findings:
                  mode === "error"
                    ? [
                        finding(
                          "technical",
                          "broken fixture is unrelated to limit",
                          [limitPath],
                        ),
                      ]
                    : [],
                outsideEvidence:
                  mode === "unexplained" || mode === "error"
                    ? []
                    : limitEvidence(limitPath).slice(0, 1),
              }),
            },
          },
        ],
        implement: [withLimit],
      },
      true,
      "Allow ten and add a limit function returning 10.",
    );
    assertStopped(start(), "verification-technical");
    const result = resume({ RETRY: "1" });
    if (mode === "explained") {
      assertSucceeded(result);
      return;
    }
    const stop = assertStopped(result, "verification-technical");
    assert.match(
      String(stop.detail),
      mode === "error"
        ? /broken fixture is unrelated to limit/
        : mode === "assertion"
          ? /Unexplained earlier assertion/
          : /Unexplained outside error: limit.test.ts#1.1/,
    );
    assertNoReview(roles());
  });
}
