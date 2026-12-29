import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertNoReview,
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  ISSUE_REPLY,
  roundWorker,
  useLaunchFixture,
} from "../../fixtures/launcher.ts";
import { verified } from "../fixtures/replies.ts";
import { setup } from "../fixtures/setup.ts";

useLaunchFixture();

test("joined loop reduction rejects weakened checks before review", () => {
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
  roundWorker(f, { reductionVerdict: "weakened" });
  assertStopped(start(), "verification-conflict");
  assertNoReview(roles());
  const data = JSON.parse(readFileSync(join(f.logs, "mapping-input"), "utf8"));
  assert.equal(data.changes[0].name, "guard");
  assert.equal(data.changes[0].before, 2);
  assert.equal(data.changes[0].after, 1);
});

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
        assertNoReview(roles());
      } else {
        assertSucceeded(result);
        const paths = JSON.parse(
          readFileSync(join(f.logs, "mapping-runs"), "utf8"),
        );
        const runs = {
          independent: JSON.parse(readFileSync(paths.independent, "utf8")),
          joined: JSON.parse(readFileSync(paths.joined, "utf8")),
        };
        assert.equal(runs.independent[0].cases[0].failed, true);
        assert.equal(runs.independent[0].cases[0].nodeAssertions, 0);
        assert.equal(runs.joined[0].cases[0].assertions, "1");
        assert.ok(roles().includes("self"));
      }
    },
  );
}
