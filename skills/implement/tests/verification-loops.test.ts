/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  ISSUE_REPLY,
  useLaunchFixture,
} from "./_launch-fixture.ts";
import { verified } from "./_verification-replies.ts";
import { setup } from "./_verification.ts";

useLaunchFixture();

for (const kind of ["expect", "assert"])
  for (const repair of [false, true])
    for (const empty of [false, true]) {
      test(
        "joined loop counts " +
          kind +
          (repair ? " after repair" : " from base") +
          (empty ? " disappear" : " decrease"),
        () => {
          const path = "list.test.ts";
          const broken = "export const list=()=>[1,2,2];";
          const fixed = "export const list=()=>[1,2];";
          const check =
            kind === "assert"
              ? "assert.ok(x>0); assert.equal(value.list().length,2);"
              : "expect(x>0).toBe(true); expect(value.list().length).toBe(2);";
          const source = `import {test,expect} from "bun:test"; import assert from "node:assert"; import * as value from "./value";
test("list",()=>{ ${empty ? "if(value.list().length===2)return;" : ""} for(const x of value.list()) ${check} });`;
          const { start, roles, f } = setup(
            {
              verify: [{ files: { [path]: source }, reply: verified }],
              implement: [
                {
                  ...IMPLEMENTED,
                  files: { "value.ts": repair ? broken : fixed },
                },
              ],
              continue: [{ ...IMPLEMENTED, files: { "value.ts": fixed } }],
            },
            false,
            "list returns one and two once each",
            { "value.ts": repair ? fixed : broken },
          );
          const result = start();
          if (empty) {
            assertStopped(result, "verification-technical");
            assert.ok(!roles().includes("self"));
          } else {
            assertSucceeded(result);
            const data = JSON.parse(
              readFileSync(join(f.logs, "mapping-input"), "utf8"),
            );
            assert.ok(
              data.runs.reductions.some(
                (r: Record<string, unknown>) =>
                  r.path === path &&
                  r.name === "list" &&
                  r.source === (repair ? "previous" : "independent") &&
                  r.kind === kind &&
                  r.before === 4 &&
                  r.after === 3,
              ),
            );
            const diff = repair ? data.repairDiff : data.implementation;
            assert.ok(
              diff.includes("-" + broken) && diff.includes("+" + fixed),
            );
            assert.ok(roles().includes("self"));
          }
          assert.equal(
            roles().filter((role) => role === "continue").length,
            repair ? 1 : 0,
          );
        },
      );
    }

for (const verdict of ["uncertain", "weakened", "missing evidence"]) {
  test("joined loop reduction rejects " + verdict, () => {
    const path = "loop.test.ts";
    const source =
      'import {test,expect} from "bun:test";import {stop} from "./value";test("guard",()=>{expect(1).toBe(1);if(stop)return;expect(2).toBe(2)});';
    const { start, f, roles } = setup(
      {
        verify: [{ files: { [path]: source }, reply: verified }],
        implement: [
          { ...IMPLEMENTED, files: { "value.ts": "export const stop=true;" } },
        ],
      },
      false,
      ISSUE_REPLY.body,
      { "value.ts": "export const stop=false;" },
    );
    writeFileSync(join(f.logs, "reduction-review"), verdict);
    assertStopped(start(), "verification-conflict");
    assert.ok(!roles().includes("self"));
    const data = JSON.parse(
      readFileSync(join(f.logs, "mapping-input"), "utf8"),
    );
    assert.equal(data.runs.reductions[0].name, "guard");
    assert.equal(data.runs.reductions[0].before, 2);
    assert.equal(data.runs.reductions[0].after, 1);
  });
}

for (const earlyReturn of [false, true]) {
  test(
    "assert.fail sentinel " +
      (earlyReturn
        ? "does not excuse a missing assert.ok"
        : "is unreachable on expected throw"),
    () => {
      const source = `import {test,expect} from "bun:test"; import assert from "node:assert"; import {run} from "./value";
test("negative",()=>{
  try { run(-1); assert.fail("must throw"); }
  catch (e) {
    ${
      earlyReturn
        ? "expect(e).toBeInstanceOf(Error); if(e.message==='negative')return; assert.ok(e.message==='negative');"
        : 'expect(e.message).toBe("negative");'
    }
  }
});`;
      const { start, roles, f } = setup(
        {
          verify: [{ files: { "negative.test.ts": source }, reply: verified }],
          implement: [
            {
              ...IMPLEMENTED,
              files: {
                "value.ts":
                  'export function run(n:number){if(n<0)throw Error("negative");return n;}',
              },
            },
          ],
        },
        false,
        "run rejects negative numbers with Error('negative')",
        { "value.ts": "export const run=(n:number)=>n;" },
      );
      const result = start();
      if (earlyReturn) {
        assertStopped(result, "verification-technical");
        assert.ok(!roles().includes("self"));
      } else {
        assertSucceeded(result);
        const { runs } = JSON.parse(
          readFileSync(join(f.logs, "mapping-input"), "utf8"),
        );
        assert.equal(runs.independent[0].cases[0].failed, true);
        assert.equal(runs.independent[0].cases[0].nodeAssertions, 0);
        assert.equal(runs.joined[0].cases[0].assertions, "1");
        assert.ok(roles().includes("self"));
      }
    },
  );
}
