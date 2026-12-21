/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import * as fc from "fast-check";
import { denyReason } from "../rm-to-trash.ts";

test("rm is denied with a reason that points to trash", () => {
  assert.match(denyReason("rm -rf /tmp/x") ?? "", /`trash <path>`/);
});

test("deletions that the Bash(rm *) deny rule does not match are denied", () => {
  for (const command of [
    'find . -name "*.tmp" -delete',
    "find . -print0 | xargs -0 rm",
    "find . -exec rm {} \\;",
  ]) {
    assert.ok(denyReason(command), `${JSON.stringify(command)} must be denied`);
  }
});

test("find deletion is denied with an absolute command, omitted path or adjacent shell separator", () => {
  for (const command of [
    "/usr/bin/find . -delete",
    "find -delete",
    "find . -delete; echo done",
    "find . -delete&& echo done",
  ]) {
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
    assert.equal(
      denyReason(command),
      null,
      `${JSON.stringify(command)} must be allowed`,
    );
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
    assert.match(
      denyReason(command) ?? "",
      /`trash <path>`/,
      `${JSON.stringify(command)} must be denied`,
    );
  }
});

test("find -delete passed to bash -c or eval is denied with a reason that points to find -delete", () => {
  for (const command of [
    "bash -c 'find . -name \"*.tmp\" -delete'",
    "eval find . -name x -delete",
    "/bin/bash -c 'eval -- find . -delete'",
  ]) {
    assert.match(
      denyReason(command) ?? "",
      /find -delete/,
      `${JSON.stringify(command)} must be denied`,
    );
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
    assert.equal(
      denyReason(command),
      null,
      `${JSON.stringify(command)} must be allowed`,
    );
  }
});

test(
  "a shell comment ends at the next newline, including in a script argument",
  { timeout: 60_000 },
  async () => {
    const joinLine = "\\\n";
    for (const command of [
      `echo ${joinLine}# ; rm x`,
      "echo hello # ; rm example",
      "# find . -delete",
      "true;# eval rm x",
      "find . # -delete",
      "bash -c 'echo hello # ; rm x'",
      "eval 'echo ok # ; rm x'",
    ]) {
      assert.equal(denyReason(command), null, command);
    }
    for (const command of [
      `echo x${joinLine}#; rm x`,
      `# comment ${joinLine}rm x`,
      "echo $(pwd)#suffix; rm x",
      "# 'ignore\nrm x # '",
      "echo hi # foo\nrm x",
      "echo x#y; rm x",
      "echo \\#; rm x",
      "echo \\ #; rm x",
      "echo '#'; rm x",
      "bash -c 'echo ok # foo\nrm x'",
    ]) {
      assert.ok(denyReason(command), command);
    }
    const prefix = fc.constantFrom(
      "",
      "echo hi ",
      "echo x;",
      "true\n",
      "echo '#tag' ",
      "find . ",
    );
    const body = fc.array(
      fc.constantFrom(
        "'",
        '"',
        "#",
        "\\",
        "; rm file",
        "find . -delete",
        " && ",
        "$(text)",
        "\t",
        "あ",
      ),
      { maxLength: 10 },
    );
    await fc.assert(
      fc.property(prefix, body, (head, parts) => {
        const line = head + "#" + parts.join("");
        assert.equal(denyReason(line), null);
        assert.match(denyReason(line + "\nrm example") ?? "", /trash <path>/);
      }),
      { numRuns: 2000, seed: 297 },
    );
  },
);

test("escaped newlines join words and escaped separators do not start commands", () => {
  const joinLine = "\\\n";
  for (const command of [
    `r${joinLine}m x`,
    `find . -del${joinLine}ete`,
    `bash -c 'r${joinLine}mdir x'`,
    "r\\m x",
  ]) {
    assert.ok(denyReason(command), command);
  }
  for (const command of [
    `echo a ${joinLine}rm x`,
    `echo "a${joinLine}; rm x"`,
    "echo a\\; rm x",
    "echo a\\| rm x",
    "echo a\\& rm x",
  ]) {
    assert.equal(denyReason(command), null, command);
  }
});
