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
} from "../../fixtures/launcher.ts";
import { verified } from "../fixtures/replies.ts";
import { setup } from "../fixtures/setup.ts";

useLaunchFixture();

const checks = {
  expect: "expect(x>0).toBe(true); expect(value.list().length).toBe(2);",
  assert: "assert.ok(x>0); assert.equal(value.list().length,2);",
};
for (const repair of [false, true])
  for (const mode of ["decrease", "expect", "assert"] as const) {
    const from = repair ? " after repair" : " from base";
    const decrease = mode === "decrease";
    test(
      "joined loop counts " +
        (decrease ? "both" + from + " decrease" : mode + from + " disappear"),
      () => {
        const path = "list.test.ts";
        const broken = "export const list=()=>[1,2,2];";
        const fixed = "export const list=()=>[1,2];";
        const cases = Object.entries(checks)
          .filter(([kind]) => decrease || mode === kind)
          .map(
            ([kind, check]) =>
              `test("list ${kind}",()=>{ ${decrease ? "" : "if(value.list().length===2)return;"} for(const x of value.list()) ${check} });`,
          );
        const source = `import {test,expect} from "bun:test"; import assert from "node:assert"; import * as value from "./value";
${cases.join("\n")}`;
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
        if (!decrease) {
          const stop = assertStopped(result, "verification-technical");
          const source = repair ? "previous" : "independent";
          const field = mode === "assert" ? "nodeAssertions" : "assertions";
          assert.ok(
            String(stop.detail).includes(source + " lost " + field + ":"),
            String(stop.detail),
          );
          assert.match(String(stop.detail), /list\.test\.ts.*list/);
          assertNoReview(roles());
        } else {
          assertSucceeded(result);
          const data = JSON.parse(
            readFileSync(join(f.logs, "mapping-input"), "utf8"),
          );
          for (const kind of ["expect", "assert"])
            assert.ok(
              data.changes.some(
                (r: Record<string, unknown>) =>
                  r.path === path &&
                  r.name === "list " + kind &&
                  r.source === (repair ? "previous" : "independent") &&
                  r.kind === kind &&
                  r.before === 4 &&
                  r.after === 3,
              ),
            );
          assert.ok(
            data.changes.some(
              (c: { inspectForTestImpact?: string[] }) =>
                c.inspectForTestImpact?.length,
            ),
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
