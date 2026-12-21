/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../_lib/gate_record.ts";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { GIT_ENV } from "../../_lib/tests/_git-repo.ts";
import { sha256, writeLaunch, type Prepared } from "../scripts/launch-state.ts";
import type { integrateCopy } from "../scripts/integration.ts";

export function legacyInventory(root: string, tree: string, paths: string[]) {
  const listed = git(["ls-tree", "-rz", "--name-only", tree], root);
  assert.ok(listed !== null);
  for (const path of listed.split("\0")) if (path) paths.push(path);
}

export async function integrationScenario(
  integrate: typeof integrateCopy,
  count: number,
  changes: number,
  edit?: (root: string) => void,
) {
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
    for (let i = 0; i < count / 2; i++)
      writeFileSync(join(root, `data-${i}`), i + "\0" + "a".repeat(65_536));
    run("add", ".");
    run("commit", "-qm", "base");
    const base = run("rev-parse", "HEAD");
    writeFileSync(join(root, "independent.test.ts"), test("independent"));
    run("add", "independent.test.ts");
    const patch = run("diff", "--cached", "--binary") + "\n";
    run("reset", "-q");
    rmSync(join(root, "independent.test.ts"));
    for (let i = Math.ceil(count / 2); i < count; i++)
      writeFileSync(join(root, `data-${i}`), i + "\0" + "a".repeat(65_536));
    for (let i = 0; i < changes; i++)
      writeFileSync(join(root, `data-${i}`), i + "\0" + "b".repeat(65_536));
    const history = {
      phase: "compared",
      original: {
        session_id: "verifier",
        findings: [],
        paths: ["independent.test.ts"],
        patch,
      },
      comparison: { session_id: "comparator", findings: [] },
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
    const start = performance.now();
    const problem = await integrate(
      prepared,
      "implementation-session",
      async (_dir, _prompt, role) => {
        assert.equal(role, "mapping");
        edit?.(root);
        return {
          session_id: "mapper",
          result: JSON.stringify({
            effective: true,
            evidence: "Both files assert 1 + 1 equals 2.",
            findings: [],
            targets: ["implementation", "independent"].map((name) => ({
              name,
              path: name + ".test.ts",
              input: "1 + 1",
              expected: "2",
              clause: body,
            })),
          }),
        };
      },
      () => null,
    );
    assert.deepEqual(readFileSync(join(root, ".git", "index")), index);
    return {
      problem,
      ms: performance.now() - start,
      joined: "integration" in stored,
    };
  } finally {
    removeTempDir(root);
  }
}
