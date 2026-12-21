/// <reference types="node" />
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

test("every test file under skills that imports _launch-fixture.ts calls useLaunchFixture at its top level", () => {
  const skills = resolve(import.meta.dirname, "../..");
  const missing: string[] = [];
  let importers = 0;
  for (const path of readdirSync(skills, {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!/\.test\.[jt]s$/.test(path)) continue;
    const source = readFileSync(join(skills, path), "utf8");
    if (!/from "[^"]*_launch-fixture\.ts"/.test(source)) continue;
    importers++;
    if (!/^useLaunchFixture\(\);$/m.test(source)) missing.push(path);
  }
  assert.ok(importers > 0, "no test file imports _launch-fixture.ts");
  assert.deepEqual(missing, []);
});
