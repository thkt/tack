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
  assert.equal(result.status, 0, `rm-to-trash.ts exited ${result.status}: ${result.stderr}`);
  if (!result.stdout) return null;
  const parsed = JSON.parse(result.stdout) as {
    hookSpecificOutput?: { permissionDecisionReason?: string };
  };
  return parsed.hookSpecificOutput?.permissionDecisionReason ?? null;
}

test("rm is denied with a reason that points to trash", () => {
  assert.match(denyReason("rm -rf /tmp/x") ?? "", /`trash <path>`/);
});

test("deletions that the Bash(rm *) deny rule does not match are denied", () => {
  for (const command of ['find . -name "*.tmp" -delete', "find . -print0 | xargs -0 rm", "find . -exec rm {} \\;"]) {
    assert.ok(denyReason(command), `${JSON.stringify(command)} must be denied`);
  }
});

test("commands that only mention rm stay allowed", () => {
  for (const command of [
    "git commit -m 'remove rm calls from the test'",
    'git commit -m "drop the rm; use trash"',
    "sed -i '' 's|rm -rf x|y|g' f",
    "git rm --cached settings.json",
    "npm run rm-cache",
    'find . -name "*.tmp"',
    "trash /tmp/x",
  ]) {
    assert.equal(denyReason(command), null, `${JSON.stringify(command)} must be allowed`);
  }
});
