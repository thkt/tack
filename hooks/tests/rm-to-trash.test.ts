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

test("find deletion is denied with an absolute command, omitted path or adjacent shell separator", () => {
  for (const command of ["/usr/bin/find . -delete", "find -delete", "find . -delete; echo done", "find . -delete&& echo done"]) {
    assert.match(denyReason(command) ?? "", /find -delete/, command);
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
    "find . -name suffix-delete",
    "find . -print; echo -delete",
    "trash /tmp/x",
  ]) {
    assert.equal(denyReason(command), null, `${JSON.stringify(command)} must be allowed`);
  }
});

test("rm passed to bash -c, sh -c, zsh -c or eval is denied with a reason that points to trash", () => {
  for (const command of [
    "bash -c 'rm x'",
    'sh -c "rm -rf x"',
    "zsh -c 'cd a && rm x'",
    "bash -lc 'rmdir x'",
    "eval rm x",
    'eval "rm x"',
    "eval 'unlink x'",
    "cd a && bash -c 'rm x'",
    "true; eval rm x",
    "sudo bash -c 'rm x'",
    "bash --norc -c 'rm x'",
    "/bin/bash -c 'rm x'",
    "eval -- rm x",
    "bash -c 'eval rm x'",
    "sudo /bin/bash --noprofile --norc -lc 'rm x'",
    "/usr/bin/zsh -f -c 'unlink x'",
    "sh -e -c 'rmdir x'",
    "eval -- 'rm x'",
  ]) {
    assert.match(denyReason(command) ?? "", /`trash <path>`/, `${JSON.stringify(command)} must be denied`);
  }
});

test("find -delete passed to bash -c or eval is denied with a reason that points to find -delete", () => {
  for (const command of ["bash -c 'find . -name \"*.tmp\" -delete'", "eval find . -name x -delete", "/bin/bash -c 'eval -- find . -delete'"]) {
    assert.match(denyReason(command) ?? "", /find -delete/, `${JSON.stringify(command)} must be denied`);
  }
});

test("shell -c and eval forms that only mention deletion stay allowed", () => {
  for (const command of [
    "bash -c 'echo rm'",
    "bash -c 'git rm --cached x'",
    'sh -c "trash x"',
    "eval echo rm",
    "git commit -m \"hook が bash -c 'rm x' を拒否する\"",
    "git commit -m 'eval rm x を拒否する'",
    "echo \"bash -c 'rm x'\"",
    "grep -n 'eval rm' hooks/rm-to-trash.ts",
    "/bin/bash --norc -c 'echo rm x'",
    "bash -c 'eval echo rm x'",
    "eval -- 'echo rm x'",
    "echo \"/bin/bash -c 'rm x'\"",
    "git commit -m \"bash --norc -c 'rm x'\"",
    "notbash -c 'rm x'",
    "git commit -m \"$(cat <<'EOF'\nhook が `eval rm x` と `bash -c 'rm x'` を拒否する (#138)\nEOF\n)\"",
  ]) {
    assert.equal(denyReason(command), null, `${JSON.stringify(command)} must be allowed`);
  }
});
