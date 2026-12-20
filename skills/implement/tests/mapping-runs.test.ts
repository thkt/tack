/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { mappingRuns } from "../scripts/integration.ts";
import { assertStopped, assertSucceeded, useLaunchFixture } from "./_launch-fixture.ts";
import { setup } from "./_verification.ts";

useLaunchFixture();

for (const count of [2, 800]) {
  test("compact only matching passes across three runs of " + count, () => {
    const cases = Array.from({ length: count }, (_, i) => ({
      suite: "suite " + i, name: "same", assertions: "2", nodeAssertions: 1, skipped: false, failed: false,
    }));
    const output = "warning: check setup\n" + cases.map(item => "(pass) " + item.suite + " > same [0.01ms]").join("\n");
    const file = { path: "other.test.ts", cases, code: 0, output };
    const required = { ...file, path: "required.test.ts" };
    const failure = { ...file, path: "failed.test.ts", code: 1, cases: [], output: "cannot load module" };
    const originals = [file, required, failure];
    const before = JSON.stringify(originals);
    const runs = mappingRuns(originals, originals, originals, [required.path]);
    for (const files of Object.values(runs)) {
      assert.deepEqual(files[0], { path: file.path, identicalPassed: count, code: 0, output: "warning: check setup" });
      assert.deepEqual(files[1], { ...required, output: "warning: check setup" });
      assert.deepEqual(files[2], failure);
    }
    assert.equal(JSON.stringify(originals), before);
    for (const difference of [{ skipped: true }, { error: true }, { failed: true }, { suite: "other" }, { nodeAssertions: 0 }, { assertions: "1" }]) {
      const changed = { ...file, cases: [{ ...cases[0], ...difference }, ...cases.slice(1)] };
      const details = mappingRuns([file], [changed], [file], []);
      assert.ok("cases" in details.implementation[0] && "cases" in details.joined[0]);
      assert.deepEqual(details.implementation[0].cases, changed.cases);
      assert.deepEqual(details.joined[0].cases, cases);
    }
  });
}

for (const mode of ["intact", "missing", "swapped"]) {
  test("mapper reads original diagnostics before accepting evidence: " + mode, () => {
    const { start, f, roles } = setup({}, false, undefined, {
      "other.test.ts": 'import {test,expect} from "bun:test"; console.warn("warning: inspect me"); for(let i=0;i<800;i++) test("same "+i,()=>expect(1).toBe(1));',
    });
    const script = join(f.bin, "claude");
    writeFileSync(script, readFileSync(script, "utf8").replace('fs.writeFileSync(logs+"/mapping-input"', `
  const { independent, implementation, joined } = data.references;
  for (const [key, ref] of Object.entries(data.references)) {
    const raw = JSON.parse(fs.readFileSync(ref.file, "utf8"));
    const i = data.runs[key].findIndex(file => file.path === "other.test.ts");
    if (!ref.tree || raw[i].cases[0].name !== "same 0" || data.runs[key][i].identicalPassed !== 800 || !raw[i].output.includes("(pass) same") ||
        !data.runs[key][i].output.includes("warning: inspect me")) process.exit(1);
  }
  if ("${mode}" === "missing") fs.unlinkSync(joined.file);
  if ("${mode}" === "swapped") fs.copyFileSync(implementation.file, independent.file);
  fs.writeFileSync(logs+"/mapping-input"`));
    if (mode === "intact") assertSucceeded(start());
    else {
      const stopped = assertStopped(start(), "verification-technical");
      assert.match(String(stopped.detail), /changed mapping evidence/);
      assert.ok(!roles().includes("self"));
    }
  });
}
