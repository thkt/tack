import { verified } from "../verification/fixtures/replies.ts";
import { setup } from "../verification/fixtures/setup.ts";
import {
  assertStopped,
  assertSucceeded,
  shaped,
  FIRST_REQUIRED,
  judging,
  IMPLEMENTED,
  REPAIRED,
  useLaunchFixture,
} from "../fixtures/launcher.ts";
import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

useLaunchFixture();

const limit = (max: number) => ({
  "value.ts": `export const allowed = (n:number) => n <= ${max};`,
});
const boundary = (n: number, expected: boolean, name = "limit") =>
  `import {test,expect} from "bun:test"; import {allowed} from "./value"; test("${name}",()=>expect(allowed(${n})).toBe(${expected}));`;

function runRepair(
  files: Record<string, string>,
  input = 10,
  locations = ["value.ts:1"],
  extra: Record<string, string> = {},
) {
  return setup(
    {
      independent: [
        { reply: shaped("ind-1", [{ ...FIRST_REQUIRED, locations }]) },
        { reply: judging("ind-2", { "1-independent-1": "fixed" }) },
      ],
      verify: [
        {
          reply: verified,
          files: { "limit.test.ts": boundary(input, true), ...extra },
        },
      ],
      implement: [{ ...IMPLEMENTED, files: limit(11) }],
      repair: [{ ...REPAIRED, files: { ...limit(10), ...files } }],
    },
    false,
    undefined,
    { ...limit(9), "existing.spec.ts": boundary(9, true) },
  );
}

test("required repair can correct only the cited independent test without replacing its case", () => {
  const corrected = boundary(11, false);
  const repairTest = (test: string, location = "limit.test.ts:1") =>
    runRepair({ "limit.test.ts": test }, 11, [location]);
  const unrelated = repairTest(corrected, "value.ts:1");
  assert.match(
    String(assertStopped(unrelated.start(), "verification-failed").detail),
    /limit\.test\.ts/,
  );
  const removed = repairTest(boundary(11, false, "another case"));
  assert.match(
    String(assertStopped(removed.start(), "verification-failed").detail),
    /Missing or duplicate case/,
  );
  writeFileSync(join(removed.worktree, "limit.test.ts"), corrected);
  assert.equal(assertSucceeded(removed.resume()).verdict, "accepted");
  assert.equal(removed.read("limit.test.ts"), corrected);
  assert.equal(removed.roles().filter((role) => role === "repair").length, 1);
});

test("one finding authorizes both cited tests but no third test, including on resume", () => {
  const corrected = boundary(11, false);
  const files = { "limit.test.ts": corrected, "other.test.ts": corrected };
  const targets = [
    "limit.test.ts:1",
    "./other.test.ts:1:2",
    "existing.spec.ts:1",
  ];
  const extra = {
    "other.test.ts": boundary(11, true),
    "third.test.ts": boundary(10, true),
  };
  const attempt = runRepair(
    { ...files, "third.test.ts": boundary(9, true) },
    11,
    targets,
    extra,
  );
  assert.match(
    String(assertStopped(attempt.start(), "verification-failed").detail),
    /third\.test\.ts/,
  );
  const prompt = readFileSync(join(attempt.f.logs, "repair-0-stdin"), "utf8");
  const editable = prompt.split("Editable tests: ")[1].split("\n")[0];
  assert.deepEqual(JSON.parse(editable).sort(), Object.keys(files).sort());
  writeFileSync(
    join(attempt.worktree, "third.test.ts"),
    extra["third.test.ts"],
  );
  assert.equal(assertSucceeded(attempt.resume()).verdict, "accepted");
  assert.equal(attempt.roles().filter((role) => role === "repair").length, 1);
});

test("production repairs must pass new regression tests", () => {
  const add = (expected: boolean) =>
    runRepair({ "extra.test.ts": boundary(11, expected) }).start();
  assertSucceeded(add(false));
  assert.match(
    String(assertStopped(add(true), "verification-failed").detail),
    /Acceptance failed: extra\.test\.ts/,
  );
});

test("production repairs cannot move an existing boundary or delete its file", () => {
  const attempt = runRepair({ "existing.spec.ts": boundary(8, true) }, 10, [
    "existing.spec.ts:1",
  ]);
  const blocked = (result: ReturnType<typeof attempt.start>) =>
    assert.match(
      String(assertStopped(result, "verification-failed").detail),
      /existing\.spec\.ts/,
    );
  blocked(attempt.start());
  unlinkSync(join(attempt.worktree, "existing.spec.ts"));
  blocked(attempt.resume());
  assert.equal(attempt.roles().filter((role) => role === "repair").length, 1);
});
