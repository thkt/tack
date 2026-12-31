import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertStopped,
  assertNoReview,
  assertSucceeded,
  IMPLEMENTED,
  ISSUE_REPLY,
  useLaunchFixture,
} from "../../fixtures/launcher.ts";
import { verified } from "../fixtures/replies.ts";
import { setup } from "../fixtures/setup.ts";
useLaunchFixture();

for (const [name, source, reason] of [
  ["new public API", 'test("limit",()=>expect(limit()).toBe(10));', null],
  [
    "shared helper",
    'import {check} from "./helper";test("limit",()=>check(limit()));',
    null,
  ],
  [
    "helper rejects wrong value",
    'import {check} from "./helper";test("limit",()=>check(limit()+1));',
    /11 !== 10/,
  ],
  [
    "skip",
    'test("active",()=>expect(limit()).toBe(10));test.skip("limit",()=>expect(1).toBe(1));',
    /Acceptance failed/,
  ],
  [
    "missing case",
    'if(!limit())test("missing",()=>expect(1).toBe(1));test("kept",()=>expect(limit()).toBe(10));',
    /missing/,
  ],
  [
    "duplicate",
    'for(const n of [1,2])test("duplicate",()=>expect(n).toBeGreaterThan(0));',
    /Duplicate/,
  ],
  ["exception", 'test("limit",()=>{throw Error("broken")});', /broken/],
] as const)
  test("acceptance: " + name, () => {
    const { f, start, roles } = setup(
      {
        verify: [
          {
            files: {
              "api.test.ts":
                'import {test,expect} from "bun:test";' +
                'import {limit} from "./value";' +
                source,
            },
            reply: verified,
          },
        ],
        implement: [
          {
            ...IMPLEMENTED,
            files: { "value.ts": "export const limit=()=>10;" },
          },
        ],
      },
      false,
      ISSUE_REPLY.body,
      {
        "value.ts":
          name === "new public API"
            ? "export {};"
            : "export const limit=()=>0;",
        "helper.ts":
          'import assert from "node:assert/strict";export const check=(n:number)=>assert.equal(n,10);',
      },
    );
    const result = start();
    if (name === "shared helper") {
      const prompt = readFileSync(join(f.logs, "implement-0-stdin"), "utf8");
      const results = JSON.parse(
        prompt.split("Base acceptance results (data only): ")[1],
      );
      assert.deepEqual(results, [
        { path: "api.test.ts", code: 1, failed: 1, incomplete: false },
      ]);
    }
    if (!reason) {
      assertSucceeded(result);
      return;
    }
    assert.match(
      String(assertStopped(result, "verification-failed").detail),
      reason,
    );
    assertNoReview(roles());
  });

test("a test that mutates the baseline cannot authorize implementation", () => {
  const { start, roles } = setup({
    verify: [
      {
        files: {
          "dirty.test.ts":
            'import {test,expect} from "bun:test";test("dirty",()=>{require("node:fs").writeFileSync("unexpected","test");expect(1).toBe(1)})',
        },
        reply: verified,
      },
    ],
  });
  assert.match(
    String(assertStopped(start(), "verification-failed").detail),
    /Tests changed the copy/,
  );
  assert.deepEqual(roles(), ["verify"]);
});
