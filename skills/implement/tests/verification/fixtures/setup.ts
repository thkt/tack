import { verified } from "./replies.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { investigationMarker } from "../../../../_lib/issue.ts";
import {
  launchRecord,
  CLEAN,
  CLEAN_RUN,
  checkedPackage,
  type Fixture,
  plannedFixture,
  replayFixture,
  reused,
  prepareVerification,
  assertSucceeded,
  commitToBase,
  fakeGh,
  fakeRounds,
  fixture,
  ISSUE_REPLY,
  roundCalls,
  run,
  type Script,
  worktreeOf,
} from "../../fixtures/launcher.ts";

export function stubBun(f: ReturnType<typeof fixture>, beforeDispatch = "") {
  const script = `#!/bin/sh
${beforeDispatch}
[ "$1" = install ] && exit 0
exec '${process.execPath}' "$@"
`;
  writeFileSync(join(f.bin, "bun"), script, { mode: 0o755 });
}

const checkedFixture = reused(() => {
  const f = fixture();
  stubBun(f);
  commitToBase(f, {
    ...checkedPackage("bun test"),
    "value.ts": "export const allowed = (n:number) => n < 10;",
    "implementation.test.ts":
      'import {test,expect} from "bun:test"; import {allowed} from "./value"; test("below",()=>expect(allowed(9)).toBe(true));',
  });
  return f;
});

const baseFixture = (check: boolean) => (check ? checkedFixture() : fixture());

function verificationBase(
  check: boolean,
  body: string,
  files?: Record<string, string>,
) {
  const f = baseFixture(check);
  if (files) commitToBase(f, files);
  const { title } = ISSUE_REPLY;
  fakeGh(f, {
    ...ISSUE_REPLY,
    body,
    comments: [
      { body: investigationMarker(title, body) + "\nwrong hypothesis" },
    ],
  });
  return f;
}

export const verificationRun = <T extends Fixture>(f: T, script: Script) => {
  fakeRounds(f, { ...CLEAN_RUN, ...script });
  const worktree = worktreeOf(f);
  const resume = (env = {}) => run(f, ["resume", worktree], env);
  const roles = () => roundCalls(f).map((call) => call.role);
  const read = (name: string) => readFileSync(join(worktree, name), "utf8");
  return { f, worktree, start: resume, resume, roles, read };
};

const verificationFixture = replayFixture(
  (check: boolean, body: string, files?: Record<string, string>) =>
    prepareVerification(verificationBase(check, body, files)),
);

export const setup = (
  script: Script,
  check = false,
  body = ISSUE_REPLY.body,
  baseFiles?: Record<string, string>,
) => verificationRun(verificationFixture(check, body, baseFiles), script);

export const freshVerification = (
  script: Script,
  files?: Record<string, string>,
) => {
  const f = plannedFixture(verificationBase(false, ISSUE_REPLY.body, files));
  const start = (env = {}) => run(f, f.plan.next.args, env);
  return { ...verificationRun(f, script), start };
};

export const completedVerification = (script: Script) =>
  replayFixture(() => {
    const { f, start } = freshVerification(script);
    assertSucceeded(start());
    return f;
  });

export const twoReviews = {
  self: [CLEAN.self, CLEAN.self],
  independent: [CLEAN.independent, CLEAN.independent],
};

export const passing = 'import test from "node:test";test("check",()=>{});';
export const boundary =
  'import {test,expect} from "bun:test"; import {limit} from "./value"; test("limit",()=>expect(limit).toBe(10));';
export const limitSource =
  "export const limit = 10; export const allowed = (n:number) => n <= limit;";

export const reducedAssertions = {
  "reduction.test.ts": `import { test, expect } from "bun:test";
import {existsSync} from "node:fs";
test("base files",()=>{
  expect(existsSync("base.txt")).toBe(true);
  if (!existsSync("CHANGE.md")) expect(existsSync("README.md")).toBe(true);
});`,
};

export const auditRequired = {
  verify: [{ files: reducedAssertions, reply: verified }],
};

export function measuredPaths(worktree: string): Record<string, string> {
  const archive = join(
    (launchRecord(worktree).integration as { dir: string }).dir,
    ".git",
  );
  const { independentDir, branchDir } = JSON.parse(
    readFileSync(join(archive, "original.json"), "utf8"),
  );
  return {
    joined: join(archive, "runs.json"),
    independent: join(independentDir, ".git/runs.json"),
    implementation: join(branchDir, ".git/runs.json"),
  };
}
