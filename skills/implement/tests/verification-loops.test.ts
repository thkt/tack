/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertNoReview,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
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
            assertNoReview(roles());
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
