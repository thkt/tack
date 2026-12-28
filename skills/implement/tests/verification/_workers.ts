import { verificationRun } from "./_verification.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fixture,
  replayFixture,
  prepareVerification,
  type Script,
} from "../fixtures/_launch-fixture.ts";

const readyFixture = replayFixture(() => prepareVerification(fixture()));

export function launch(script: Script = {}) {
  const f = readyFixture();
  const { worktree: root, roles, start } = verificationRun(f, script);
  return { f, root, roles, start };
}

export function blocking(waiting: string) {
  const signal = waiting === "implement" ? "verify" : "implement";
  const hook = `
if (role === "verify" || role === "implement") {
  fs.writeFileSync(logs + "/" + role + "-cwd", process.cwd());
  fs.writeFileSync(logs + "/" + role + "-head", require("node:child_process").execFileSync("git", ["rev-parse","HEAD"]));
}
if (role === "${waiting}") {
  if (waitForValue(() => fs.existsSync(logs + "/${signal}-done"), 5000, 25)) fs.writeFileSync(logs + "/released", role);
}
`;
  return {
    beforeTurn: hook,
    afterReply: 'fs.writeFileSync(logs + "/" + role + "-done", role);',
  };
}

export const response = (session_id: string, result: object) => ({
  session_id,
  result: JSON.stringify(result),
});
export const accepted = (id: string) =>
  response(id, {
    expected: "10 is accepted",
    conditions: [{ clause: "10 is accepted", method: "test" }],
    findings: [],
  });
export const readLog = (f: ReturnType<typeof fixture>, name: string) =>
  readFileSync(join(f.logs, name), "utf8");
