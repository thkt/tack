import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseObject } from "../../_lib/repository.ts";
import { proofTimeoutMs } from "./launch/state.ts";

export const fullCheckEnv = () => ({
  ...process.env,
  REIN_FULL: "1",
  REIN_BASE: "HEAD",
});

export const recordingVariables = [
  "REIN_RECORD_DIR",
  "REIN_RECORD_TOP",
  "REIN_RECORD_TEST",
];

export const testSelector = (provider: unknown) =>
  provider === "rein" ? selectTests : null;

function selectTests(
  dir: string,
  tests: string[],
  changed: Set<string>,
  required: Set<string>,
) {
  const result = spawnSync("./bin/rein", ["--repo", dir, "selection"], {
    cwd: join(import.meta.dirname, "../../.."),
    input: JSON.stringify({ tests, changed: [...changed] }),
    encoding: "utf8",
    timeout: proofTimeoutMs(),
  });
  if (result.status !== 0 || result.error) return tests;
  const reply = parseObject(result.stdout);
  if (reply?.kind !== "some" || !Array.isArray(reply.tests)) return tests;
  const selected = new Set(reply.tests);
  if (!selected.size || !required.isSubsetOf(selected)) return tests;
  const paths = tests.filter((path) => selected.has(path));
  return paths.length === reply.tests.length ? paths : tests;
}
