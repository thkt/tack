import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { junitReport } from "../../scripts/proof.ts";
import { treeHash } from "../../../_lib/gate.ts";
import { StageTiming } from "../../scripts/timing.ts";
import { measure } from "../../scripts/verification/measurement.ts";
import { passedRun } from "../../scripts/verification/audit.ts";
import { setup, passing } from "./fixtures/setup.ts";
import { verified } from "./fixtures/replies.ts";
import {
  git,
  useLaunchFixture,
  assertStopped,
  checkedPackage,
  rewriteLaunch,
} from "../fixtures/launcher.ts";

useLaunchFixture();

const ui = "page.test.vite.ts";
const xml = `<testsuites tests="1"><testsuite name="${ui}"><testcase classname="${ui}" name="page"/></testsuite></testsuites>`;

test("a different suite or a collection failure cannot stand in for the requested test", () => {
  const foreign = xml.replace(ui, "other.test.ts");
  const broken = xml.replace(
    'name="page"/>',
    `name="${ui}"><failure type="Error"/></testcase>`,
  );
  for (const report of [foreign, broken])
    assert.deepEqual(junitReport(report, ui, true).cases, []);
});

test("a mixed project measures only listed Vitest cases and preserves Bun controls", async () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "mixed-tests-"));
  const root = temp.path;
  git(root, "init", "-q");
  const write = (path: string, content: string) =>
    writeFileSync(join(root, path), content);
  const scripts = {
    "test:run": "bun test",
    "test:dom": "vitest run --config dom.ts",
    unrelated: "vitest run",
  };
  write("package.json", JSON.stringify({ scripts }));
  write(
    "api.test.ts",
    'import {test,expect} from "bun:test";const x=<number>1;test("native",()=>expect(x).toBe(1))',
  );
  write("node.test.ts", 'import test from "node:test";test("node",()=>{})');
  write(ui, 'import {it} from "vitest";it("page",()=>{})');
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  writeFileSync(
    join(root, "node_modules/.bin/vitest"),
    `#!/bin/sh
set -eu
case " $* " in *" --config dom.ts "*) ;; *) exit 1;; esac
case "$1" in
 list) printf '[{"file":"%s/${ui}"}]' "$(pwd -P)" ;;
 run) case " $* " in *" ./${ui} "*) ;; *) exit 1;; esac
      case " $* " in *" --reporter=junit "*) ;; *) exit 1;; esac
      for arg do
        case "$arg" in --outputFile=*) echo '${xml}' > "\${arg#*=}";; esac
      done ;;
esac
`,
    { mode: 0o755 },
  );
  const timing = new StageTiming(join(root, ".git"));
  const run = (...paths: string[]) =>
    measure(root, treeHash(root)!, timing, "independent", {
      checks: ["test:run", "test:dom"],
      paths,
    });
  const results = await run(ui, "api.test.ts", "node.test.ts");
  assert.ok(Array.isArray(results), JSON.stringify(results));
  assert.ok(results.every(passedRun));
  assert.deepEqual(results.flatMap((f) => f.cases.map((c) => c.name)).sort(), [
    "native",
    "node",
    "page",
  ]);

  async function stopped(path: string) {
    const error = await run(path);
    assert.ok(
      typeof error === "string" &&
        error.startsWith("No matching test results: " + path),
    );
  }
  write(
    "outside.test.vite.ts",
    'import {test} from "bun:test";test("would pass if forced",()=>{})',
  );
  await stopped("outside.test.vite.ts");
  write("empty.test.ts", 'import {it} from "vitest"');
  await stopped("empty.test.ts");
  write("api.test.ts", 'import {test} from "bun:test"; const a=');
  await stopped("api.test.ts");
});

test("a missing agreed Vitest executable stops before implementation even when Bun would pass", () => {
  const { f, start, roles } = setup(
    { verify: [{ files: { "api.test.ts": passing }, reply: verified }] },
    true,
    undefined,
    checkedPackage("vitest run"),
  );
  rewriteLaunch(f, (record) => ({
    ...record,
    required_scripts: ["check:feedback"],
  }));
  const result = assertStopped(start(), "verification-failed");
  assert.match(String(result.detail), /vitest|ENOENT/i);
  assert.deepEqual(roles(), ["verify"]);
});
