/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  baseOf,
  commitToBase,
  FEATURE_TITLE,
  type Fixture,
  fixture,
  git,
  ISSUE,
  launchRecord,
  prepare,
  headOf,
  worktreeOf,
  reused,
  logLines,
} from "./_launch-fixture.ts";

export const MANIFEST = `${JSON.stringify({ name: "target", private: true, scripts: { "check:feedback": "echo checked" } })}\n`;

const INSTALL = { npm: "ci", bun: "install" };

export const checking = reused(
  "checking",
  (
    files: Record<string, string> = {
      "package.json": MANIFEST,
      "package-lock.json": "{}\n",
    },
    runner: keyof typeof INSTALL = "npm",
    child: string = "",
  ): Fixture => {
    const f = fixture();
    commitToBase(f, files);
    writeFileSync(
      join(f.bin, runner),
      `#!/bin/sh
[ "$1" = "${INSTALL[runner]}" ] && exit 0
${runner === "bun" ? `[ "$1" = "run" ] || exec '${process.execPath}' "$@"\n` : ""}case "$PWD" in */tack-verify-*/repo) exit 0;; esac
pwd -P > "$LOGS/check-cwd"
printf '%s\\n' "$*" >> "$LOGS/check-calls"
n=$(wc -l < "$LOGS/check-calls" | tr -d ' ')
code=$( [ -f "$LOGS/check-exits" ] && sed -n "\${n}p" "$LOGS/check-exits")
${child}
echo "check $n started"
echo "lint error in src.ts on run $n" >&2
exit \${code:-0}
`,
      { mode: 0o755 },
    );
    assert.equal(prepare(f).status, 0);
    return f;
  },
);

export const checkExits = (f: Fixture, codes: number[]): void =>
  writeFileSync(
    join(f.logs, "check-exits"),
    codes.map((code) => `${code}\n`).join(""),
  );

export const checkCalls = (f: Fixture) => logLines(f, "check-calls");

export const checksOf = (f: Fixture): Record<string, unknown>[] =>
  launchRecord(worktreeOf(f)).checks as Record<string, unknown>[];

export const assertOneCommitOnBase = (f: Fixture): void => {
  assert.equal(headOf(f, "HEAD^"), baseOf(f));
  assert.equal(
    git(worktreeOf(f), "log", "-1", "--format=%s"),
    `${FEATURE_TITLE} (#${ISSUE})`,
  );
  assert.equal(git(worktreeOf(f), "status", "--porcelain"), "");
};
