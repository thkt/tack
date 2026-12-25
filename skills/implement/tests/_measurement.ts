import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import * as gate from "../../_lib/gate_record.ts";

export type Drift = {
  at: "independent" | "joined" | "apply";
  edit: "addition" | "deletion" | "same mtime";
};
export const driver = import.meta.filename;
const drift: Drift | null = JSON.parse(process.env.MEASUREMENT_DRIFT ?? "null");
const logs = process.env.LOGS!;
const root = process.env.MEASUREMENT_ROOT!;
const tracked = root && join(root, "tracked-0");
const stamp = new Date("2026-01-01T00:00:00Z");

function edit() {
  switch (drift?.edit) {
    case "addition":
      writeFileSync(join(root, "late-addition"), "late\n");
      break;
    case "deletion":
      rmSync(tracked);
      break;
    case "same mtime": {
      const before = statSync(tracked);
      const bytes = readFileSync(tracked);
      bytes[0] = 120;
      writeFileSync(tracked, bytes);
      utimesSync(tracked, before.atime, before.mtime);
      break;
    }
    default:
      assert.fail("Missing edit");
  }
  writeFileSync(join(logs, "application-edit-observed"), "yes");
}

export function duringTest() {
  if (!drift) return;
  const side = existsSync(".git/implementation.patch")
    ? "joined"
    : "independent";
  if (drift.at === side) edit();
}

async function prepare() {
  const { preparedAt, writeLaunch } =
    await import("../scripts/launch-state.ts");
  const { verify } = await import("../scripts/verification.ts");
  const p = preparedAt(root)!;
  const body = "fixture content";
  p.stored.verification = {
    base: p.launch.base,
    body,
    issue_digest: p.launch.issue_digest,
  };
  writeLaunch(p.launchPath, p.stored);
  let requests = 0;
  const result = await verify(p, body, async (dir) => {
    if (++requests === 1) {
      writeFileSync(
        join(dir, "independent.test.ts"),
        `import {test,expect} from "bun:test";
 import {duringTest} from ${JSON.stringify(driver)};
 test("fixture content",()=>{expect(1+1).toBe(2);duringTest()});`,
      );
      return {
        session_id: "measurement-verifier",
        result: JSON.stringify({ expected: "fixture executes", findings: [] }),
      };
    }
    return {
      session_id: "measurement-comparator",
      result: JSON.stringify({ reason: "fixture assertion", findings: [] }),
    };
  });
  assert.equal(result, null);
}

async function observeHashes() {
  // @ts-expect-error
  // oxlint-disable-next-line no-restricted-imports
  const { mock } = await import("bun:test");
  const original = { ...gate };
  mock.module("../../_lib/gate_record.ts", () => ({
    ...original,
    treeHash(root: string, paths?: string[]) {
      const tree = original.treeHash(root, paths);
      appendFileSync(
        join(logs, "hashes"),
        JSON.stringify({ root, tree }) + "\n",
      );
      return tree;
    },
  }));
}
async function integrate() {
  if (!drift) await observeHashes();
  const { preparedAt } = await import("../scripts/launch-state.ts");
  const { integrateCopy } = await import("../scripts/integration.ts");
  const p = preparedAt(root)!;
  const mode = drift?.edit;
  if (mode === "same mtime") utimesSync(tracked, stamp, stamp);
  const before = drift ? gate.treeHash(root) : null;
  const index =
    drift &&
    gate.git(
      ["rev-parse", "--path-format=absolute", "--git-path", "index"],
      root,
    )!;
  const bytes = index && readFileSync(index);
  const problem = await integrateCopy(
    p,
    "measurement-implementer",
    async () => ({
      session_id: "measurement-mapper",
      result: JSON.stringify({
        effective: true,
        evidence: "fixture content assertion executed",
        targets: [
          {
            path: "independent.test.ts",
            name: "fixture content",
            clause: "fixture content",
            input: "1+1",
            expected: "2",
          },
        ],
        findings: [],
      }),
    }),
    () => null,
  );
  if (!drift) return assert.equal(problem, null);
  assert.ok(problem && index);
  if (drift.at !== "apply")
    assert.equal(existsSync(join(root, "independent.test.ts")), false);
  assert.equal(p.stored.integration, undefined);
  assert.ok(existsSync(join(logs, "application-edit-observed")));
  assert.equal(gate.git(["rev-parse", "HEAD"], root), p.launch.base);
  assert.deepEqual(readFileSync(index), bytes);
  assert.notEqual(gate.treeHash(root), before);
  if (mode === "addition")
    assert.equal(readFileSync(join(root, "late-addition"), "utf8"), "late\n");
  if (mode === "deletion") assert.equal(existsSync(tracked), false);
  if (mode === "same mtime") {
    assert.equal(readFileSync(tracked)[0], 120);
    assert.equal(statSync(tracked).mtimeMs, stamp.getTime());
  }
}

if (import.meta.main) {
  switch (process.argv[2]) {
    case "verify":
      await prepare();
      break;
    case "integrate":
      await integrate();
      break;
    case "edit":
      edit();
      break;
    default:
      assert.fail("Unknown measurement step");
  }
  console.log(JSON.stringify({ ok: true }));
}
