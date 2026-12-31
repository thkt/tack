import { verificationRun } from "./setup.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fixture,
  replayFixture,
  prepareVerification,
  type Script,
} from "../../fixtures/launcher.ts";

const readyFixture = replayFixture(() => prepareVerification(fixture()));

export function launch(script: Script = {}) {
  const f = readyFixture();
  const { worktree: root, roles, start } = verificationRun(f, script);
  return { f, root, roles, start };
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
