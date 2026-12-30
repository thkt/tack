import { reducedAssertions } from "../../fixtures/setup.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { git } from "../../../../../_lib/gate.ts";
import {
  createTempDir,
  removeTempDir,
} from "../../../../../_lib/sweep-temp-dirs.ts";
import { GIT_ENV } from "../../../../../_lib/tests/fixtures/repository.ts";
import {
  sha256,
  writeLaunch,
  type Prepared,
} from "../../../../scripts/launch/state.ts";
import { integrateCopy } from "../../../../scripts/verification/join.ts";

async function integrationScenario(edit?: (root: string) => void) {
  const root = createTempDir("tree-hash-integration-");
  const run = (...args: string[]) => {
    const result = git(args, root, GIT_ENV);
    assert.notEqual(result, null, args.join(" "));
    return result!;
  };
  try {
    run("init", "-q");
    run("config", "gc.auto", "0");
    run("config", "maintenance.auto", "false");
    const body = "Both implementation and independent assertions execute.";
    const test = (name: string) =>
      `import {test} from 'node:test'; import assert from 'node:assert/strict'; test('${name}', () => assert.equal(1 + 1, 2));\n`;
    writeFileSync(join(root, "implementation.test.ts"), test("implementation"));
    for (let i = 0; i < 2; i++)
      writeFileSync(join(root, `data-${i}`), i + "\0" + "a".repeat(65_536));
    run("add", ".");
    run("commit", "-qm", "base");
    const base = run("rev-parse", "HEAD");
    writeFileSync(
      join(root, "independent.test.ts"),
      edit ? reducedAssertions["reduction.test.ts"] : test("independent"),
    );
    run("add", "independent.test.ts");
    const patch = run("diff", "--cached", "--binary") + "\n";
    run("reset", "-q");
    rmSync(join(root, "independent.test.ts"));
    for (let i = 2; i < 4; i++)
      writeFileSync(join(root, `data-${i}`), i + "\0" + "a".repeat(65_536));
    writeFileSync(join(root, "data-0"), "0\0" + "b".repeat(65_536));
    writeFileSync(join(root, "CHANGE.md"), "updated");
    const history = {
      phase: "frozen",
      original: {
        session_id: "verifier",
        expected: body,
        conditions: [{ clause: body, method: "test" }],
        findings: [],
        paths: ["independent.test.ts"],
        patch,
      },
    };
    const issue_digest = sha256(body);
    const verification = {
      base,
      issue_digest,
      body,
      history,
      patch,
      paths: ["independent.test.ts"],
      seal: sha256(JSON.stringify([base, issue_digest, body, history])),
    };
    const dir = join(root, ".git", "agent-gate");
    mkdirSync(dir);
    const stored = {
      base,
      issue_digest,
      agreement_generation: 1,
      verification,
    };
    const prepared: Prepared = {
      gate: { root, dir },
      launchPath: join(dir, "launch.json"),
      stored,
      launch: {
        base,
        issue_digest,
        issue: 259,
        repository: "test/repo",
        branch: "test",
        base_branch: "main",
      },
    };
    writeLaunch(prepared.launchPath, stored);
    const index = readFileSync(join(root, ".git", "index"));
    const problem = await integrateCopy(
      prepared,
      "implementation-session",
      async (_dir, _prompt, role) => {
        assert.equal(role, "mapping");
        edit?.(root);
        return {
          session_id: "mapper",
          result: JSON.stringify({
            conditions: [
              { id: 0, caseIds: [0, 1], verdict: "test", evidence: body },
            ],
            changes: [{ id: 0, verdict: "preserved", evidence: body }],
            failures: [],
            evidence: body,
          }),
        };
      },
      () => null,
    );
    assert.deepEqual(readFileSync(join(root, ".git", "index")), index);
    return {
      problem,
      joined: "integration" in stored,
    };
  } finally {
    removeTempDir(root);
  }
}

test("integration executes both originals and applies independent tests with mixed working content", async () => {
  const result = await integrationScenario();
  assert.equal(result.problem, null);
  assert.equal(result.joined, true);
});

test("an external edit during mapping prevents integration from publishing stale success", async () => {
  const result = await integrationScenario((root) => {
    const edit = spawnSync(process.execPath, [
      "-e",
      "require('node:fs').writeFileSync(process.argv[1], 'edited by another process')",
      join(root, "data-0"),
    ]);
    assert.equal(edit.status, 0);
  });
  assert.equal(result.problem?.reason, "verification-technical");
  assert.match(result.problem?.detail ?? "", /Audit inputs changed/);
  assert.equal(result.joined, false);
});
