/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const CLI_SCRIPTS = [
  "skills/dr/scripts/pre-check.ts",
  "skills/dr/scripts/update-index.ts",
  "skills/dr/scripts/validate-dr.ts",
  "skills/outcome/scripts/validate-outcome.ts",
  "skills/scoping/scripts/find-prior-research.ts",
  "skills/scoping/scripts/verify-issue.ts",
  "skills/implement/scripts/launch.ts",
];

const CLI_SHEBANG = "#!/usr/bin/env bun";
const CLI_MODE = "100755";
const LIB_MODE = "100644";

interface TrackedEntry {
  mode: string;
  path: string;
}

function trackedScripts(): TrackedEntry[] {
  const output = execFileSync("git", ["ls-files", "-s", "--", ":(glob)skills/*/scripts/*.ts"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [meta = "", path = ""] = line.split("\t");
      return { mode: meta.split(" ")[0] ?? "", path };
    });
}

function readFirstLine(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8").split(/\r?\n/, 1)[0] ?? "";
}

function scriptModeViolations(
  entries: readonly TrackedEntry[],
  firstLine: (path: string) => string,
): string[] {
  const modeByPath = new Map(entries.map((entry) => [entry.path, entry.mode]));
  const violations: string[] = [];
  for (const path of CLI_SCRIPTS) {
    const mode = modeByPath.get(path);
    if (mode === undefined) {
      violations.push(`${path}: not tracked`);
      continue;
    }
    if (mode !== CLI_MODE) violations.push(`${path}: mode ${mode}, expected ${CLI_MODE}`);
    const line = firstLine(path);
    if (line !== CLI_SHEBANG) violations.push(`${path}: first line "${line}", expected "${CLI_SHEBANG}"`);
  }
  for (const { path, mode } of entries) {
    if (CLI_SCRIPTS.includes(path)) continue;
    if (mode !== LIB_MODE) violations.push(`${path}: mode ${mode}, expected ${LIB_MODE}`);
  }
  return violations;
}

const validEntries = (): TrackedEntry[] => CLI_SCRIPTS.map((path) => ({ mode: CLI_MODE, path }));
const shebangOnly = () => CLI_SHEBANG;

test("the skill CLI scripts are tracked with mode 100755 and open with #!/usr/bin/env bun, and every other skill script is tracked with mode 100644", () => {
  assert.deepEqual(scriptModeViolations(trackedScripts(), readFirstLine), []);
});

test("the mode check reports a CLI script tracked with a mode other than 100755", () => {
  const entries = validEntries();
  entries[1] = { mode: LIB_MODE, path: CLI_SCRIPTS[1] ?? "" };
  assert.deepEqual(scriptModeViolations(entries, shebangOnly), [
    `${CLI_SCRIPTS[1]}: mode ${LIB_MODE}, expected ${CLI_MODE}`,
  ]);
});

test("the mode check reports a CLI script missing from the tracked files", () => {
  assert.deepEqual(scriptModeViolations(validEntries().slice(1), shebangOnly), [
    `${CLI_SCRIPTS[0]}: not tracked`,
  ]);
});

test("the shebang check reports a CLI script whose first line is not #!/usr/bin/env bun", () => {
  const firstLine = (path: string) => (path === CLI_SCRIPTS[0] ? "#!/usr/bin/env node" : CLI_SHEBANG);
  assert.deepEqual(scriptModeViolations(validEntries(), firstLine), [
    `${CLI_SCRIPTS[0]}: first line "#!/usr/bin/env node", expected "${CLI_SHEBANG}"`,
  ]);
});

test("the library mode check reports an unlisted script tracked with a mode other than 100644, and accepts 100644", () => {
  const entries = [
    ...validEntries(),
    { mode: CLI_MODE, path: "skills/example/scripts/helper.ts" },
    { mode: LIB_MODE, path: "skills/example/scripts/shared.ts" },
  ];
  assert.deepEqual(scriptModeViolations(entries, shebangOnly), [
    `skills/example/scripts/helper.ts: mode ${CLI_MODE}, expected ${LIB_MODE}`,
  ]);
});

test("the library mode check reports nothing when no unlisted script is tracked", () => {
  assert.deepEqual(scriptModeViolations(validEntries(), shebangOnly), []);
});
