import assert from "node:assert/strict";
import test from "node:test";
import {
  assertStopped,
  assertNoReview,
  assertSucceeded,
  IMPLEMENTED,
  ISSUE_REPLY,
  useLaunchFixture,
  roundWorker,
} from "../../fixtures/launcher.ts";
import { setup } from "../fixtures/setup.ts";
import { readLog } from "../fixtures/workers.ts";
useLaunchFixture();
test("a confirmed code defect alone goes to repair alongside a shared failure", () => {
  const implementation = (limit: number) => ({
    ...IMPLEMENTED,
    files: { "value.ts": "export const limit = " + limit + ";" },
  });
  const { f, start, resume, roles } = setup(
    {
      implement: [implementation(9)],
      continue: [implementation(10)],
    },
    false,
    ISSUE_REPLY.body,
    {
      "outside.test.ts":
        'import {test,expect} from "bun:test"; test("unrelated",()=>expect(process.env.JOIN_READY).toBe("yes"));',
    },
  );
  roundWorker(f, {
    mapping: `
  if (fs.readFileSync("value.ts","utf8").includes("= 9")) {
    const conditions=[{id:0,verdict:"implementation",caseIds:cases.filter(c=>c.required).map(c=>c.id),evidence:"exported nine instead of ten"}];
    const changes=data.changes.map((_,id)=>({id,verdict:"preserved",evidence:"source"}));
    const failures=cases.filter(c=>c.status==="FFF").map(c=>({id:c.id,verdict:"shared",evidence:"unrelated environment"}));
    process.stdout.write(JSON.stringify({type:"result",session_id:"mapper",result:JSON.stringify({conditions,changes,failures,evidence:"confirmed"})}));
    process.exit(0);
  }
  if(!data.conditions.some(c=>c.clause.includes("exported nine instead of ten")))process.exit(1);
  `,
  });
  const stop = assertStopped(
    start({ JOIN_READY: "no" }),
    "verification-technical",
    "retry",
  );
  assert.equal(roles().filter((role) => role === "continue").length, 1);
  const prompt = readLog(f, "continue-0-stdin");
  assert.match(prompt, /exported nine instead of ten/);
  assert.doesNotMatch(prompt, /outside.test.ts/);
  assert.match(String(stop.detail), /outside.test.ts/);
  assertNoReview(roles());
  assertSucceeded(resume({ JOIN_READY: "yes" }));
  assert.equal(roles().filter((role) => role === "continue").length, 1);
});

test("fresh measurement replaces a failed observation after environment repair", () => {
  const { start, resume, roles, f } = setup({}, false, ISSUE_REPLY.body, {
    "outside.test.ts":
      'import {test,expect} from "bun:test";test("environment",()=>expect(process.env.EXPECTED_LIMIT).toBe("10"));',
  });
  assertStopped(
    start({ EXPECTED_LIMIT: "9" }),
    "verification-technical",
    "retry",
  );
  const before = JSON.parse(readLog(f, "mapping-runs"));
  assertSucceeded(resume({ EXPECTED_LIMIT: "10" }));
  const after = JSON.parse(readLog(f, "mapping-runs"));
  for (const side of ["independent", "implementation", "joined"])
    assert.notEqual(after[side], before[side]);
  assert.ok(!roles().includes("continue"));
});
