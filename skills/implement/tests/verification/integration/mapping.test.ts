import assert from "node:assert/strict";
import test from "node:test";
import {
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  useLaunchFixture,
  roundWorker,
} from "../../fixtures/launcher.ts";
import { auditRequired, setup } from "../fixtures/setup.ts";

useLaunchFixture();

for (const mode of ["intact", "missing", "swapped", "corrupt index"]) {
  test(
    "compact audit keeps omitted successes indexed and seals diagnostics: " +
      mode,
    () => {
      const { start, f, roles } = setup(auditRequired, false, undefined, {
        "other.test.ts":
          'import {test,expect} from "bun:test"; console.warn("warning: inspect me"); for(let i=0;i<800;i++) test("same "+i,()=>expect(1).toBe(1));',
      });
      roundWorker(f, {
        mapping: `
  if ("references" in data || "cases" in data || "base" in data) process.exit(1);
  const index = JSON.parse(fs.readFileSync(data.fullIndex,"utf8"));
  if (index.filter(c=>c.path==="other.test.ts" && c.status==="--P").length!==800) process.exit(1);
  const { independent, implementation, joined } = runs;
  for (const [path,rows] of data.files) {
    for (const row of rows) {
      const c=index[row[0]];
      if (path!==c.path || JSON.stringify(row)!==JSON.stringify([c.id,c.status,c.name,c.suite,c.assertions,c.nodeAssertions])) process.exit(1);
    }
  }
  for (const file of Object.values(runs)) {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const i = raw.findIndex(file => file.path === "other.test.ts");
    if(file!==joined){if(i!==-1) process.exit(1); continue;}
    if (raw[i].cases[0].name !== "same 0" || cases.some(c=>c.path==="other.test.ts") || !raw[i].output.includes("warning: inspect me")) process.exit(1);
  }
  if ("${mode}" === "corrupt index") fs.writeFileSync(data.fullIndex, "[]");
  if ("${mode}" === "missing") fs.unlinkSync(joined);
  if ("${mode}" === "swapped") fs.copyFileSync(implementation, independent);
`,
      });
      if (mode === "intact") assertSucceeded(start());
      else {
        const stopped = assertStopped(start(), "verification-technical");
        assert.match(String(stopped.detail), /Audit inputs changed/);
        assert.ok(!roles().includes("self"));
      }
    },
  );
}

for (const corrupt of [false, true]) {
  test(
    "oversized mapping input is readable and verified, corrupt=" + corrupt,
    () => {
      const { start, f } = setup({
        ...auditRequired,
        implement: [
          {
            ...IMPLEMENTED,
            files: {
              "branch with space.test.ts":
                'import {test} from "bun:test";for(let i=0;i<800;i++)test("branch with a long descriptive case name for compact input overflow "+i,()=>{});',
              "large.ts": "export const text = '" + "x".repeat(50000) + "';",
            },
          },
        ],
      });
      roundWorker(f, {
        mapping: `
  if (stdin.length > 52000 || !data.omittedInput) process.exit(1);
  if (cases.length < 800 || JSON.stringify(data.required)!==JSON.stringify(["reduction.test.ts", "branch with space.test.ts"])) process.exit(1);
  if (${corrupt}) fs.writeFileSync(data.omittedInput, "{}");
`,
      });
      if (corrupt)
        assert.match(
          String(assertStopped(start(), "verification-technical").detail),
          /Audit inputs changed/,
        );
      else assertSucceeded(start());
    },
  );
}
