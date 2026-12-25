/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import {
  editId,
  assertNoReview,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  ISSUE_REPLY,
  useLaunchFixture,
} from "./_launch-fixture.ts";
import {
  assessments,
  verified,
  finding,
  draft,
  comparison,
} from "./_verification-replies.ts";
import { limitEvidence, setup } from "./_verification.ts";

useLaunchFixture();

for (const style of ["expect", "strict", "require"]) {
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
  for (const mode of [
    "target",
    "partial target",
    "partial kept",
    "partial conflict",
    "partial conflict returns",
    "repair returns",
    "base failure",
    "partial addition",
    "product throws",
    "product removed",
  ]) {
    if (
      style === "require" &&
      !["base failure", "partial addition", "product throws"].includes(mode)
    )
      continue;
    test("joined assertion reachability " + mode + " " + style, () => {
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
          ? fixed.replace(
              "n<=10",
              'n===9 ? (()=>{throw Error("bug")})() : n<=10',
            )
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
      const { start, resume, roles } = setup(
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
      );
      let result = start();
      if (partial) {
        assertStopped(result, "verification-technical");
        result = resume();
      }
      if (skipped) {
        assert.match(
          String(assertStopped(result, "verification-technical").detail),
          /Missing, duplicate or unexecuted/,
        );
        assertNoReview(roles());
      } else {
        assertSucceeded(result);
        assert.ok(roles().includes("self"));
      }
      assert.equal(
        roles().filter((role) => role === "continue").length,
        repair ? 1 : 0,
      );
    });
  }
}
