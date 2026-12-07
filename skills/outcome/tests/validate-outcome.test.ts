/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertStdoutShape,
  fixture,
  runCli,
  withTempHome,
} from "../../_lib/tests/_cli-fixture.ts";
import { main } from "../scripts/validate-outcome.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, "..", "scripts", "validate-outcome.ts");
const REPO_ROOT = join(HERE, "..", "..", "..");

interface ValidateOutcomeCase {
  name: string;
  files?: Record<string, string>;
  argv: string[];
  exit: number;
  stdout: string;
}

const CASES = JSON.parse(
  readFileSync(join(HERE, "fixtures", "validate-outcome-cases.json"), "utf8"),
) as ValidateOutcomeCase[];

const PLACEHOLDER = "<target-path>";

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

type Runner = (argv: string[], cwd: string) => Run;

function runInProcess(argv: string[], cwd: string): Run {
  const previousCwd = process.cwd();
  const writeStdout = process.stdout.write;
  const writeStderr = process.stderr.write;
  let stdout = "";
  let stderr = "";
  process.stdout.write = ((chunk: string) => {
    stdout += chunk;
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => {
    stderr += chunk;
    return true;
  }) as typeof process.stderr.write;
  process.chdir(cwd);
  try {
    return { status: main(argv), stdout, stderr };
  } finally {
    process.chdir(previousCwd);
    process.stdout.write = writeStdout;
    process.stderr.write = writeStderr;
  }
}

function runCase(testCase: ValidateOutcomeCase, runner: Runner): void {
  let cwd = REPO_ROOT;
  let argv = testCase.argv;
  let placeholders: Record<string, string> = {};
  let workDir: string | undefined;
  try {
    if (testCase.files !== undefined) {
      workDir = mkdtempSync(join(tmpdir(), "validate-outcome-case-"));
      cwd = workDir;
      const [fileName, content] = Object.entries(testCase.files)[0] ?? ["OUTCOME.md", undefined];
      const targetPath = join(workDir, fileName);
      if (content !== undefined) writeFileSync(targetPath, content);
      argv = testCase.argv.map((token) => (token === PLACEHOLDER ? targetPath : token));
      placeholders = { [PLACEHOLDER]: targetPath };
    }
    const run = runner(argv, cwd);
    assert.equal(run.status, testCase.exit, `${testCase.name}: exit code (stderr: ${run.stderr})`);
    assertStdoutShape(run.stdout, testCase.stdout, placeholders, {}, testCase.name);
  } finally {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  }
}

test(
  "every frozen case in validate-outcome-cases.json reproduces the frozen " +
    "exit code and stdout JSON with file resolved from the case's argv",
  () => {
    assert.ok(CASES.length > 0, "the frozen fixture carries at least one case");
    withTempHome((home) => {
      for (const testCase of CASES) {
        runCase(fixture(CASES, testCase.name), (argv, cwd) =>
          runCli(SCRIPT, home, "", argv, { cwd }),
        );
      }
    });
  },
);

test(
  "every frozen case in validate-outcome-cases.json yields the frozen exit code " +
    "and stdout JSON when the validator is called as a function",
  () => {
    for (const testCase of CASES) {
      runCase(fixture(CASES, testCase.name), runInProcess);
    }
  },
);

test("no argument returns 1, writes nothing to stdout, and writes the argument, the stdout keys, the states, the flows and the exit codes to stderr", () => {
  const run = runInProcess([], REPO_ROOT);
  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.match(run.stderr, /^Usage: validate-outcome\.ts <outcome-file>\n/);
  assert.match(run.stderr, /\nstdout: JSON \{ file, state, flow, errors, warnings, checks \}\n/);
  assert.match(run.stderr, /\n {2}state: absent \| empty \| ok\n/);
  assert.match(run.stderr, /\n {2}flow: +generate \| update\n/);
  assert.match(run.stderr, /\nexit: 0 if no errors \(warnings allowed\), 1 if errors\n$/);
});

test("no argument exits 1 with nothing on stdout and a stderr line starting with Usage:", () => {
  withTempHome((home) => {
    const run = runCli(SCRIPT, home, "", [], { cwd: REPO_ROOT });
    assert.equal(run.status, 1, `exit code (stderr: ${run.stderr})`);
    assert.equal(run.stdout, "");
    assert.match(run.stderr, /^Usage:/);
  });
});

interface Verdict {
  status: number | null;
  state: string;
  errors: string[];
  checks: string[];
}

function validate(content: string): Verdict {
  const workDir = mkdtempSync(join(tmpdir(), "validate-outcome-inline-"));
  try {
    const target = join(workDir, "OUTCOME.md");
    writeFileSync(target, content);
    const run = runInProcess([target], workDir);
    const { state, errors, checks } = JSON.parse(run.stdout) as Verdict;
    return { status: run.status, state, errors, checks };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function outcomeWithBehavior(behavior: string): string {
  return (
    "# OUTCOME\n\n## Outcome state\n\n### Behavior\n\n" +
    `${behavior}\n\n` +
    "## Non-goals\n\n- Rewriting the release pipeline.\n\n" +
    "## Constraints\n\n- GitHub Actions only.\n"
  );
}

const UNFILLED_BEHAVIORS: Array<[string, string]> = [
  ["a bullet holding only TBD", "- TBD"],
  ["an indented bullet holding only TBD", "  - TBD"],
  ["a two-digit numbered item holding only TBD", "10. TBD"],
  ["TBD followed by trailing spaces", "TBD  "],
  ["a bullet marker with no text", "-"],
];

for (const [label, behavior] of UNFILLED_BEHAVIORS) {
  test(`Behavior made of ${label} is reported as state empty with no errors`, () => {
    const verdict = validate(outcomeWithBehavior(behavior));
    assert.equal(verdict.state, "empty");
    assert.deepEqual(verdict.errors, []);
    assert.equal(verdict.status, 0);
  });
}

test("Behavior made of one emphasised word is reported as state ok", () => {
  assert.equal(validate(outcomeWithBehavior("*Shipped.*")).state, "ok");
});

test("a file whose four sections are all level-2 headings holding TBD reports all_sections=unfilled", () => {
  const verdict = validate(
    "# OUTCOME\n\n## Outcome state\n\nTBD\n\n## Behavior\n\nTBD\n\n" +
      "## Non-goals\n\nTBD\n\n## Constraints\n\nTBD\n",
  );
  assert.equal(verdict.state, "empty");
  assert.ok(verdict.checks.includes("all_sections=unfilled"), verdict.checks.join(","));
});

test("a file without a Behavior heading is reported as state empty with missing_section:Behavior and exit 1", () => {
  const verdict = validate(
    "# OUTCOME\n\n## Outcome state\n\nA reviewer trusts the diff.\n\n" +
      "## Non-goals\n\n- Rewriting the release pipeline.\n\n" +
      "## Constraints\n\n- GitHub Actions only.\n",
  );
  assert.equal(verdict.state, "empty");
  assert.deepEqual(verdict.errors, ["missing_section:Behavior"]);
  assert.equal(verdict.status, 1);
});

const PLACEHOLDER_LINES: Array<[string, string, string[]]> = [
  [
    "an indented brace-only line with trailing spaces is a placeholder",
    "  {placeholder}  ",
    ["placeholder_left:1 [{placeholder}]"],
  ],
  [
    "a table cell padded with two spaces before the braces is a placeholder",
    "- A reviewer trusts the diff.\n\n| Time |  {bound} |",
    ["placeholder_left:1 [{bound}]"],
  ],
  ["a prose line ending with braces is not a placeholder", "- The CLI returns {status, findings}", []],
  [
    "a prose line starting with braces is not a placeholder",
    "{status, findings} is the returned shape.",
    [],
  ],
];

for (const [name, behavior, errors] of PLACEHOLDER_LINES) {
  test(name, () => {
    const verdict = validate(outcomeWithBehavior(behavior));
    assert.deepEqual(verdict.errors, errors);
    assert.equal(verdict.status, errors.length > 0 ? 1 : 0);
  });
}
