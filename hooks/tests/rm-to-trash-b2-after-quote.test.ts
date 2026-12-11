/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "rm-to-trash.ts");

function denyReason(command: string): string | null {
  const result = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  if (!result.stdout) return null;
  const parsed = JSON.parse(result.stdout) as { hookSpecificOutput?: { permissionDecisionReason?: string } };
  return parsed.hookSpecificOutput?.permissionDecisionReason ?? null;
}

test("eval followed by a quoted string that DELETE_VERB's tail also matches is denied as B2", () => {
  assert.match(denyReason('eval "/bin"/rm x') ?? "", /`trash <path>`/);
});
