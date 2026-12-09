/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { useLaunchFixture } from "./_launch-fixture.ts";

useLaunchFixture();

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "_launch-fixture.ts");

const WAITING_TEST = 'test("waits 300 ms", async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });';

const bunTestWithShortFlag = (body: string): string => {
  const scratch = mkdtempSync(join(tmpdir(), "launch-fixture-timeout-"));
  try {
    const file = join(scratch, "waiting.test.ts");
    writeFileSync(file, `import test from "node:test";\n${body}\n${WAITING_TEST}\n`);
    const result = spawnSync(process.execPath, ["test", "--timeout=50", file], { cwd: scratch, encoding: "utf8" });
    return `${result.stdout}\n${result.stderr}`;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

test("a test file that calls useLaunchFixture at its top level keeps the fixture timeout when bun test gets a shorter --timeout", () => {
  const output = bunTestWithShortFlag(`import { useLaunchFixture } from ${JSON.stringify(FIXTURE)};\nuseLaunchFixture();`);
  assert.match(output, /\b1 pass\b/, output);
  assert.match(output, /\b0 fail\b/, output);
});

test("a test file that does not call useLaunchFixture times out at the --timeout bun test gets", () => {
  const output = bunTestWithShortFlag("");
  assert.match(output, /timed out after 50ms/, output);
  assert.match(output, /\b1 fail\b/, output);
});
