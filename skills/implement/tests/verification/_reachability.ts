import assert from "node:assert/strict";
import test from "node:test";
import {
  editId,
  replayFixture,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  ISSUE_REPLY,
  useLaunchFixture,
  assertNoReview,
} from "../fixtures/_launch-fixture.ts";
import { verified, finding, draft, comparison } from "./_replies.ts";
import { limitRecheck, limitEvidence, setup } from "./_verification.ts";

const bunExpect = {
  style: "expect",
  imports: "",
  equal: (input: string, wanted: string) => `expect(${input}).toBe(${wanted})`,
};
const strict = {
  style: "strict",
  imports: 'import {strict as assert} from "node:assert";',
  equal: (input: string, wanted: string) => `assert.equal(${input},${wanted})`,
};
const commonJS = {
  ...strict,
  style: "require",
  imports: 'const assert=require("node:assert");',
};
export const standard = [bunExpect, strict];
export const all = [...standard, commonJS];
const branch = 'test("branch",()=>expect(1).toBe(1));';
const path = "cross.test.ts";

interface Scenario {
  partial?: boolean;
  repair?: boolean;
  addition?: boolean;
  conflict?: boolean;
  skipped?: boolean;
  breakOrdinary?: boolean;
  throws?: boolean;
  removed?: boolean;
  boundary?: boolean;
}
export function reachability(scenarios: [string, typeof standard, Scenario][]) {
  useLaunchFixture();
  for (const [label, styles, scenario] of scenarios) {
    const {
      partial,
      repair,
      addition,
      conflict,
      skipped,
      breakOrdinary,
      throws,
      removed,
      boundary = addition,
    } = scenario;
    for (const { style, imports, equal } of styles) {
      const prepare = () => {
        const base =
          'import invariant from "node:assert"; export const allowed=(n:number)=>{' +
          (removed ? "invariant(n);" : "") +
          "return n<10;}; export const parse=(s:string)=>{" +
          (throws ? "invariant(s);" : 'if(!s)throw Error("empty");') +
          "return Number(s)};";
        const product = (allowed: string, parse: string) =>
          `export const allowed=(n:number)=>${allowed}; export const limit=()=>10; export const parse=${parse};`;
        const fixed = product(
          conflict
            ? "n<=(process.env.TACK_TEST_RETURN_EARLY ? 11 : 10)"
            : skipped
              ? "n<=11"
              : "n<=10",
          "Number",
        );
        const broken = breakOrdinary
          ? product('n===9 ? (()=>{throw Error("bug")})() : n<=10', "Number")
          : product("n<=10", '()=>{throw Error("empty")}');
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
        const suite = partial
          ? `describe("new",()=>{const limit=value.limit();test("limit",()=>${equal("limit", "10")});});`
          : "";
        const corrected = header + check(after) + suite;
        const findings = [];
        if (!addition)
          findings.push({
            ...finding("test", "target", [path]),
            targets: [
              { path, name: "target", id: editId(path, original, before) },
            ],
          });
        if (partial) findings.push(finding("coverage", "limit", [path]));
        const { f, start, resume, roles } = setup(
          {
            verify: [
              { files: { [path]: original }, reply: verified },
              {
                reply: draft("v2", "corrected", [], {
                  [path]: {
                    replace: addition ? undefined : [after],
                    append: addition
                      ? check(after) + suite
                      : suite || undefined,
                  },
                }),
              },
            ],
            compare: [
              comparison("c", ...findings),
              limitRecheck(
                path,
                "base",
                "base lacks agreed behavior",
                findings.length,
                partial ? limitEvidence(path) : [],
              ),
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
        const first = start();
        if (partial) assertStopped(first, "verification-technical");
        return { ...f, first, resume, roles };
      };
      const arrange = conflict ? replayFixture(prepare) : prepare;
      for (const early of conflict ? [false, true] : [false]) {
        const name = early ? label + " returns" : label;
        test(`joined assertion reachability ${name} ${style}`, () => {
          const { first, resume, roles } = arrange();
          const result = partial
            ? resume({ TACK_TEST_RETURN_EARLY: early ? "1" : "" })
            : first;
          if (skipped || early) {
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
  }
}
