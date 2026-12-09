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

test("each deletion verb is denied with a reason that points to trash", () => {
  for (const verb of ["rm", "rmdir", "unlink", "shred"]) {
    assert.match(denyReason(`${verb} /tmp/x`) ?? "", /^rm-to-trash: 削除は `trash <path>`/, verb);
  }
});

test("find with -delete is denied with the find reason and find without it is allowed", () => {
  assert.match(denyReason('find . -name "*.tmp" -delete') ?? "", /^rm-to-trash: find -delete は/);
  assert.equal(denyReason('find . -name "*.tmp"'), null);
});

test("a command with an unclosed quote is still denied when it starts with rm", () => {
  assert.match(denyReason('rm -rf "/tmp/x') ?? "", /^rm-to-trash: 削除は/);
});

const DENIED = [
  "cd /tmp\nrm -rf x",
  "cd /tmp && rm -rf x",
  "true; rm x",
  "(rm x)",
  "sudo rm -rf /tmp/x",
  "env rm /tmp/x",
  "time rm -rf /tmp/x",
  "/bin/rm -rf /tmp/x",
  'find . -name "*.tmp" -exec rm {} \\;',
  "find . -print0 | xargs -0 rm",
  "FOO=1 rm -rf /tmp/x",
  "FOO=1 BAR=2 rm -rf /tmp/x",
];

const ALLOWED = [
  "sed -i '' 's|rm -rf x|y|g' f",
  "git commit -m 'remove rm calls from the test'",
  'git commit -m "drop the rm; use trash"',
  "echo 'rm -rf danger' > note.txt",
  "trash /tmp/x",
  "git rm --cached settings.json",
  "npm run rm-cache",
  "ls ./rm",
  "git status",
];

test("a deletion at a command head, behind a wrapper, an env prefix or find -exec is denied", () => {
  for (const command of DENIED) {
    assert.ok(denyReason(command), `${JSON.stringify(command)} must be denied`);
  }
});

test("rm inside quotes or as an argument, and trash itself, stay allowed", () => {
  for (const command of ALLOWED) {
    assert.equal(denyReason(command), null, `${JSON.stringify(command)} must be allowed`);
  }
});
