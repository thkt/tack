import assert from "node:assert/strict";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { treeHash } from "../../../_lib/gate_record.ts";
import {
  assertSucceeded,
  commitToBase,
  fakeClaude,
  fixture,
  headOf,
  implementAndFinalize,
  launchRecord,
  outputOf,
  prepare,
  SESSION_CHANGE,
  SESSION_REPLY,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

test("an independent process editing equal-size content during a successful check cannot authorize the old success", () => {
  const f = fixture();
  commitToBase(f, {
    "package.json": JSON.stringify({
      name: "target",
      private: true,
      scripts: { "check:feedback": "echo checked" },
    }),
    "package-lock.json": "{}\n",
    "watched.txt": "safe0000\n",
  });
  writeFileSync(
    join(f.logs, "editor.ts"),
    `
    import { appendFileSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
    const path = "watched.txt";
    appendFileSync(process.env.LOGS + "/check-inputs", JSON.stringify(readFileSync(path, "utf8")) + "\\n");
    const before = statSync(path);
    writeFileSync(path, "safe1111\\n");
    utimesSync(path, before.atime, before.mtime);
    const after = statSync(path);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) process.exit(9);
    writeFileSync(process.env.LOGS + "/edit-observed", readFileSync(path));
  `,
  );
  writeFileSync(
    join(f.bin, "npm"),
    `#!/bin/sh
[ "$1" = "ci" ] && exit 0
"${process.execPath}" "$LOGS/editor.ts" || exit $?
exit 0
`,
    { mode: 0o755 },
  );
  assertSucceeded(prepare(f));
  const head = headOf(f);
  utimesSync(join(worktreeOf(f), "watched.txt"), 1_700_000_000, 1_700_000_000);
  fakeClaude(f, SESSION_CHANGE + SESSION_REPLY);
  const result = implementAndFinalize(f);
  assert.equal(
    readFileSync(join(f.logs, "edit-observed"), "utf8"),
    "safe1111\n",
  );
  assert.equal(
    readFileSync(join(worktreeOf(f), "watched.txt"), "utf8"),
    "safe1111\n",
  );
  const inputs = readFileSync(join(f.logs, "check-inputs"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string);
  assert.equal(inputs[0], "safe0000\n");
  if (outputOf(result).ok === true) {
    assert.equal(
      inputs.at(-1),
      "safe1111\n",
      JSON.stringify({
        result: outputOf(result),
        inputs,
        checks: launchRecord(worktreeOf(f)).checks,
      }),
    );
    const checks = launchRecord(worktreeOf(f)).checks as Record<
      string,
      unknown
    >[];
    assert.equal(checks.at(-1)?.outcome, "passed");
    assert.equal(checks.at(-1)?.tree, treeHash(worktreeOf(f)));
  } else {
    assert.equal(headOf(f), head);
  }
});
