import { junitCommand, vitestPlan } from "./runner.ts";
import { recordingVariables } from "./rein.ts";
import { XML, resolveSync } from "bun";
import { runnerOf } from "../../_lib/repository.ts";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { testJobs } from "./pool.ts";
import { runInGroup } from "./processes.ts";
import { errorMessage, msFromEnv, proofTimeoutMs } from "./launch/state.ts";

export type Proof =
  | { kind: "test"; path: string; content: string }
  | { kind: "ast-grep"; rule: string };

export interface Match {
  file: string;
  text: string;
  line: number;
  end_line: number;
  byteOffset?: { start: number; end: number };
}

type UnrunnableReason =
  | "expand"
  | "path"
  | "not-bun"
  | "install"
  | "timeout"
  | "no-testcase"
  | "no-ast-grep"
  | "rule"
  | "error";

interface AssertionFailure {
  line: number;
  column: number;
  message: string;
}

export type Judgment =
  | {
      verdict: "fails" | "passes";
      output: string;
      matches?: Match[];
      failures?: AssertionFailure[];
      failure_reason?: string;
    }
  | { verdict: "unrunnable"; reason: UnrunnableReason; output: string };

const OUTPUT_TAIL = 2_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 300_000;
const STRIPPED_CHILD_ENV = ["BUN_OPTIONS", ...recordingVariables];
const STRIPPED_GIT_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
];

const tailOf = (text: string): string => text.slice(-OUTPUT_TAIL);

const envWithout = (
  names: string[],
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of names) delete env[name];
  return { ...env, ...extra };
};

export const proofEnv = () => envWithout(STRIPPED_CHILD_ENV);

const runGroup = (
  argv: string[],
  cwd: string,
  timeoutMs: number,
  keepStdout = false,
) =>
  runInGroup(argv, cwd, timeoutMs, {
    env: proofEnv(),
    tail: OUTPUT_TAIL,
    keepStdout,
  });

const gitIn = (repo: string, args: string[], index: string): string | null => {
  const result = spawnSync("git", args, {
    cwd: repo,
    env: envWithout([...STRIPPED_CHILD_ENV, ...STRIPPED_GIT_ENV], {
      GIT_INDEX_FILE: index,
    }),
    encoding: "utf8",
  });
  return result.status === 0
    ? null
    : tailOf(
        `${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}`,
      );
};

const expandTree = (
  repo: string,
  tree: string,
  work: string,
): string | null => {
  const index = join(work, "index");
  const failed = gitIn(repo, ["read-tree", "--", `${tree}^{tree}`], index);
  if (failed !== null) return failed;
  mkdirSync(join(work, "tree"));
  return gitIn(
    repo,
    ["checkout-index", "-a", `--prefix=${join(work, "tree")}/`],
    index,
  );
};

export const isTestName = (name: string): boolean =>
  name.includes(".test.") || name.includes(".spec.");

export const isProofPath = (path: string): boolean => {
  const parts = path.split("/");
  return (
    !path.startsWith("/") &&
    !path.includes("\0") &&
    parts.every((part) => part !== "" && part !== "..") &&
    isTestName(parts.at(-1)!)
  );
};

const declaresBun = (root: string): boolean => {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    );
    const manager = (manifest as { packageManager?: unknown } | null)
      ?.packageManager;
    return typeof manager === "string" && manager.startsWith("bun@");
  } catch {
    return false;
  }
};

const isWritableAt = (root: string, path: string): boolean => {
  const parts = path.split("/");
  for (let end = 1; end < parts.length; end += 1) {
    const stat = lstatSync(join(root, ...parts.slice(0, end)), {
      throwIfNoEntry: false,
    });
    if (stat === undefined) return true;
    if (!stat.isDirectory()) return false;
  }
  const target = lstatSync(join(root, path), { throwIfNoEntry: false });
  return (
    target === undefined || (!target.isSymbolicLink() && !target.isDirectory())
  );
};

const elements = (node: XML.Node) =>
  node.children.filter(
    (item): item is XML.Node => typeof item !== "string" && "name" in item,
  );

function testcases(node: XML.Node): XML.Node[] {
  if (node.name === "testcase") return [node];
  return node.name === "testsuite" || node.name === "testsuites"
    ? elements(node).flatMap(testcases)
    : [];
}

function junitEntries(xml: string, vitestPath?: string): XML.Node[] {
  if (!xml) return [];
  try {
    const root = XML.parse(xml, { compact: false });
    return vitestPath ? vitestCases(root, vitestPath) : testcases(root);
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

function vitestCases(root: XML.Node, path: string) {
  const suites = elements(root);
  const suite = suites[0];
  if (
    root.name !== "testsuites" ||
    suites.length !== 1 ||
    suite.name !== "testsuite" ||
    suite.attributes.name !== path
  )
    return [];
  const entries = elements(suite).filter((node) => node.name === "testcase");
  if (Number(root.attributes.tests) !== entries.length) return [];
  for (const entry of entries) {
    const { classname, file, name } = entry.attributes;
    if (
      classname !== path ||
      (file !== undefined && file !== path) ||
      (name === path && failureOf(entry))
    )
      return [];
    entry.attributes.file = path;
  }
  return entries;
}

const failureOf = (entry: XML.Node) =>
  elements(entry).find((child) => child.name === "failure");
const traceOf = (node: XML.Node) =>
  node.children.filter((child) => typeof child === "string").join("");

export interface JUnitCase {
  name: string;
  suite?: string;
  error?: boolean;
  skipped: boolean;
  failed: boolean;
}

export const junitReport = (xml: string, path?: string, vitest = false) =>
  parseCases(junitEntries(xml, vitest ? path : undefined), path);

function parseCases(entries: XML.Node[], path?: string) {
  const outside = ({ attributes }: XML.Node) =>
    attributes.name === "(unhandled error)" && attributes.line === undefined;
  const cases: JUnitCase[] = entries
    .filter(
      (entry) => !outside(entry) && (!path || entry.attributes.file === path),
    )
    .map((entry) => {
      const { name, classname } = entry.attributes;
      const outcomes = elements(entry).map((child) => child.name);
      return {
        ...(path && { suite: classname ?? "" }),
        name: name ?? "",
        ...(outcomes.includes("error") && { error: true }),
        skipped: outcomes.includes("skipped"),
        failed: outcomes.includes("failure"),
      };
    });
  return { cases, unhandled: entries.some(outside) };
}

const unrunnable = (reason: UnrunnableReason, output: string): Judgment => ({
  verdict: "unrunnable",
  reason,
  output,
});

const assertionFailures = (
  cases: XML.Node[],
  path: string,
): AssertionFailure[] =>
  cases.flatMap((entry) => {
    const failure = failureOf(entry);
    if (
      failure?.attributes.type !== "AssertionError" ||
      failure.attributes.message === undefined
    )
      return [];
    const message = failure.attributes.message.trim();
    const frame = /^\s*(?:at |❯ )(.+):(\d+):(\d+)$/m.exec(traceOf(failure));
    const file = path.replace(/^\.\//, "");
    if (frame)
      return frame[1] === file
        ? [{ line: Number(frame[2]), column: Number(frame[3]), message }]
        : [];
    const { line, assertions } = entry.attributes;
    if (
      cases.length !== 1 ||
      entry.attributes.file !== file ||
      assertions !== "1" ||
      !/^\d+$/.test(line)
    )
      return [];
    return [{ line: Number(line), column: 0, message }];
  });

const judgeTest = async (
  work: string,
  root: string,
  path: string,
  content: string,
  checks?: string[],
): Promise<Judgment> => {
  const runner = runnerOf(root);
  if (!runner && !declaresBun(root)) return unrunnable("not-bun", "");
  let output = "";
  if (runner) {
    const installed = await runGroup(
      [runner.file, ...runner.install],
      root,
      msFromEnv("LAUNCH_PROOF_INSTALL_TIMEOUT_MS", DEFAULT_INSTALL_TIMEOUT_MS),
    );
    if ("error" in installed)
      return unrunnable("install", tailOf(installed.error));
    if (installed.timedOut || installed.code !== 0)
      return unrunnable("install", installed.output);
    output = installed.output;
  }
  if (!isWritableAt(root, path)) return unrunnable("path", output);
  try {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  } catch (error) {
    return unrunnable("path", tailOf(errorMessage(error)));
  }
  const plan = await vitestPlan(root, [path], checks, proofEnv());
  if (typeof plan === "string") return unrunnable("error", plan);
  const xml = join(work, "junit.xml");
  const timeoutMs = proofTimeoutMs();
  const { args, vitest } = junitCommand(plan, "bun", path, xml, timeoutMs);
  const ran = await runGroup(args, root, timeoutMs);
  if ("error" in ran) return unrunnable("no-testcase", tailOf(ran.error));
  if (ran.timedOut) return unrunnable("timeout", ran.output);
  const report = existsSync(xml) ? readFileSync(xml, "utf8") : "";
  const entries = junitEntries(report, vitest ? path : undefined);
  if (plan && entries.some((e) => e.attributes.file !== path))
    return unrunnable("error", ran.output);
  const { cases, unhandled } = parseCases(entries);
  if (unhandled)
    return unrunnable(cases.length ? "error" : "no-testcase", ran.output);
  if (cases.some((item) => item.error)) return unrunnable("error", ran.output);
  if (cases.some((item) => item.failed)) {
    const failures = assertionFailures(entries, path);
    const position = failures.length
      ? { failures }
      : {
          failures,
          failure_reason: "JUnit provided no matching assertion frame",
        };
    return { verdict: "fails", output: ran.output, ...position };
  }
  if (ran.code === 0 && cases.some((item) => !item.skipped))
    return { verdict: "passes", output: ran.output };
  return unrunnable("no-testcase", ran.output);
};

type ScannedMatch = {
  file?: unknown;
  text?: unknown;
  range?: {
    byteOffset?: { start?: unknown; end?: unknown };
    start?: { line?: unknown };
    end?: { line?: unknown };
  };
} | null;

const matchOf = (entry: ScannedMatch, functions: boolean): Match | null => {
  const start = entry?.range?.start?.line;
  const end = entry?.range?.end?.line;
  if (
    typeof entry?.file !== "string" ||
    typeof entry.text !== "string" ||
    typeof start !== "number" ||
    typeof end !== "number"
  )
    return null;
  const match = {
    file: entry.file,
    text: entry.text,
    line: start + 1,
    end_line: end + 1,
  };
  if (!functions) return match;
  const bytes = entry.range?.byteOffset;
  if (typeof bytes?.start !== "number" || typeof bytes.end !== "number")
    return null;
  return { ...match, byteOffset: { start: bytes.start, end: bytes.end } };
};

const matchesOf = (stdout: string, functions: boolean): Match[] | null => {
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (!Array.isArray(parsed)) return null;
    const matches = parsed.map((entry) => matchOf(entry, functions));
    return matches.every((match) => match !== null) ? matches : null;
  } catch {
    return null;
  }
};

const startsWithShebang = (path: string): boolean => {
  const head = Buffer.alloc(2);
  const fd = openSync(path, "r");
  try {
    return (
      readSync(fd, head, 0, 2, 0) === 2 && head.toString("latin1") === "#!"
    );
  } finally {
    closeSync(fd);
  }
};

export const astGrepCommand = (
  bundled = join(
    import.meta.dirname,
    "../../../node_modules/@ast-grep/cli/ast-grep",
  ),
): string[] => {
  if (process.env.LAUNCH_AST_GREP) return [process.env.LAUNCH_AST_GREP];
  if (!existsSync(bundled)) return ["ast-grep"];
  if (!startsWithShebang(bundled)) return [bundled];
  try {
    const native = require(
      resolveSync("./postinstall.js", dirname(bundled)),
    ).resolveBinaryPath();
    if (native && existsSync(native)) return [native];
  } catch {}
  return [process.execPath, bundled];
};

const judgeAstGrep = async (
  work: string,
  root: string,
  rule: string,
  paths: string[] = [],
): Promise<Judgment> => {
  const yml = join(work, "rule.yml");
  writeFileSync(yml, rule);
  const only = paths.length === 0 ? [] : ["--", ...paths];
  const ran = await runGroup(
    [...astGrepCommand(), "scan", "--rule", yml, "--json=compact", ...only],
    root,
    proofTimeoutMs(),
    true,
  );
  if ("error" in ran) return unrunnable("no-ast-grep", tailOf(ran.error));
  if (ran.timedOut) return unrunnable("timeout", ran.output);
  const matches =
    ran.code === 0 ? matchesOf(ran.stdout, paths.length > 0) : null;
  if (matches === null) return unrunnable("rule", ran.output);
  return {
    verdict: matches.length > 0 ? "fails" : "passes",
    output: ran.output,
    matches,
  };
};

function proofDirectory() {
  try {
    const path = createTempDir(
      "launch-proof-",
      process.env.LAUNCH_PROOF_DIR || undefined,
    );
    return {
      path,
      [Symbol.dispose]() {
        try {
          removeTempDir(path);
        } catch {}
      },
    };
  } catch (error) {
    return unrunnable("expand", tailOf(errorMessage(error)));
  }
}

const judgeInTree = async (
  repo: string,
  tree: string,
  judge: (work: string, root: string) => Promise<Judgment>,
): Promise<Judgment> => {
  const directory = proofDirectory();
  if ("verdict" in directory) return directory;
  using work = directory;
  try {
    const failed = expandTree(repo, tree, work.path);
    if (failed !== null) return unrunnable("expand", failed);
    return await judge(work.path, join(work.path, "tree"));
  } catch (error) {
    return unrunnable("error", tailOf(errorMessage(error)));
  }
};

export interface Fault {
  path: string;
  before: string;
  after: string;
}

export const runProof = async (
  repo: string,
  tree: string,
  proof: Proof,
  fault?: Fault,
  checks?: string[],
): Promise<Judgment> => {
  if (proof.kind === "test" && !isProofPath(proof.path))
    return unrunnable("path", "");
  return judgeInTree(repo, tree, async (work, root) => {
    if (fault) {
      const { path, before, after } = fault;
      if (
        !before ||
        after === before ||
        path
          .split("/")
          .some((part) => !part || part === ".." || part === ".") ||
        isTestName(path) ||
        !isWritableAt(root, path)
      )
        return unrunnable("path", "Invalid fault target");
      const target = join(root, path);
      const source = readFileSync(target, "utf8");
      if (source.split(before).length !== 2)
        return unrunnable("path", "Fault target must occur once");
      writeFileSync(
        target,
        source.replace(before, () => after),
      );
    }
    return proof.kind === "test"
      ? judgeTest(work, root, proof.path, proof.content, checks)
      : judgeAstGrep(work, root, proof.rule);
  });
};

export function reviewProofs(repo: string, checks?: string[]) {
  const results = new Map<string, Promise<Judgment>>();
  const waiting: (() => void)[] = [];
  let available = testJobs();
  return (tree: string, proof: Proof, fault?: Fault) => {
    const key = JSON.stringify([
      tree,
      proof,
      fault && [fault.path, fault.before, fault.after],
    ]);
    return results.getOrInsertComputed(key, async () => {
      if (available) available--;
      else await new Promise<void>((resolve) => waiting.push(resolve));
      try {
        return await runProof(repo, tree, proof, fault, checks);
      } finally {
        const next = waiting.shift();
        if (next) next();
        else available++;
      }
    });
  };
}
export type ReviewProof = ReturnType<typeof reviewProofs>;

export const scanTree = (
  repo: string,
  tree: string,
  rule: string,
  paths: string[],
): Promise<Judgment> =>
  judgeInTree(repo, tree, (work, root) =>
    judgeAstGrep(work, root, rule, paths),
  );

export const introducedMatches = (base: Match[], current: Match[]): Match[] => {
  const keyOf = ({ file, text }: Match) => JSON.stringify([file, text]);
  const remaining = Map.groupBy(base, keyOf);
  return current.filter(
    (match) => remaining.get(keyOf(match))?.pop() === undefined,
  );
};
