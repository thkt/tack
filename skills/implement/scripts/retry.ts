/// <reference types="node" />
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { basename, dirname, join, sep } from "node:path";
import { git } from "../../_lib/gate_record.ts";
import { checkCommandOf } from "./check.ts";
import {
  nonEmpty,
  objectOf,
  parseObject,
  runQuiet,
  sha256,
  type Prepared,
} from "./launch-state.ts";

const bunBuildInfo = (data: Buffer, root: string) =>
  data.length > 26 &&
  data.subarray(0, 10).toString() === "bun check\0" &&
  data.readBigUInt64LE(10) === BigInt(data.length - 26) &&
  data.includes(join(root, "tsconfig.json"));

const hash = (value: unknown) =>
  nonEmpty(value) && /^[a-f0-9]{64}$/.test(value);
function hashes(value: unknown) {
  const entries = objectOf(value);
  return (
    entries &&
    Object.values(entries).every(
      (item) =>
        nonEmpty(item) &&
        /^(?:missing|type:other|(?:list:|tree:)?[a-f0-9]{64})$/.test(item),
    )
  );
}

function reinOutput(name: string, text: string) {
  if (name === ".gitignore") return text === "*\n";
  if (name !== "records.json" && name !== "verified.json") return false;
  const record = parseObject(text);
  if (!record || text !== JSON.stringify(record, null, 2) + "\n") return false;
  if (name === "verified.json")
    return (
      record.version === 1 &&
      Object.keys(record).length === 4 &&
      nonEmpty(record.comparison) &&
      /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(record.comparison) &&
      hash(record.basis) &&
      hashes(record.files)
    );
  const tests = objectOf(record.tests);
  return (
    record.version === 4 &&
    Object.keys(record).length === 2 &&
    !!tests &&
    Object.values(tests).every((value) => {
      const entry = objectOf(value);
      return (
        entry &&
        hash(entry.basis) &&
        hashes(entry.inputs) &&
        Object.keys(entry).length === (entry.failed === true ? 3 : 2)
      );
    })
  );
}

function writerState(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const schema = db.prepare("SELECT sql FROM sqlite_schema").all();
    if (
      schema.length !== 1 ||
      schema[0].sql !==
        "CREATE TABLE verification (id INTEGER PRIMARY KEY, issued INTEGER, published INTEGER)"
    )
      return;
    const rows = db
      .prepare("SELECT id, issued, published FROM verification")
      .all();
    if (rows.length !== 1 || rows[0].id !== 1) return;
    const { issued, published } = rows[0];
    if (
      typeof issued === "number" &&
      Number.isSafeInteger(issued) &&
      issued > 0 &&
      typeof published === "number" &&
      Number.isSafeInteger(published) &&
      published >= 0 &&
      published <= issued
    )
      return { issued, published };
  } finally {
    db.close();
  }
}

type Records = Record<
  string,
  { mode: number; digest?: string; writer?: ReturnType<typeof writerState> }
>;

export function stableRecords(
  before: Records,
  after: Records,
  check: { outcome: string; log_tail: string; timed_out?: unknown } | null,
) {
  if (JSON.stringify(before) === JSON.stringify(after)) return true;
  if (
    !after[".gitignore"] ||
    Object.entries(before).some(
      ([name, prior]) => after[name]?.mode !== prior.mode,
    )
  )
    return false;
  const writer = after["writers.sqlite"]?.writer;
  if (check?.timed_out === true && writer) {
    const prior = before["writers.sqlite"]?.writer;
    return (
      writer.issued === (prior?.issued ?? 0) + 1 &&
      writer.published === (prior?.published ?? 0) &&
      before["records.json"]?.digest === after["records.json"]?.digest &&
      before["verified.json"]?.digest === after["verified.json"]?.digest &&
      check.log_tail.includes("再実行: bun run check:feedback")
    );
  }
  if (!after["records.json"]) return false;
  if (
    check?.outcome === "passed" &&
    writer &&
    writer.issued !== writer.published
  )
    return false;
  if (check?.outcome === "passed")
    return check.log_tail.includes(
      "選択したqualityが成功しました。全体checkの成功ではありません",
    );
  return (
    check?.timed_out === true &&
    check.log_tail.includes("rein未完了:") &&
    !Object.keys(before).length &&
    !after["verified.json"] &&
    after["records.json"].digest ===
      sha256(JSON.stringify({ version: 4, tests: {} }, null, 2) + "\n")
  );
}

const recordMode = (path: string) => {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 256 * 1024 * 1024)
    throw new Error("Unreadable integration record");
  return stat.mode;
};
function retryRecords(archive: string, gateDir: string, overflow: unknown) {
  const originalPath = join(archive, ".git", "original.json");
  const required = [originalPath];
  recordMode(originalPath);
  const initial = readFileSync(originalPath);
  const original = parseObject(initial.toString());
  const isCopy = (dir: unknown): dir is string =>
    nonEmpty(dir) &&
    dirname(dir) === gateDir &&
    basename(dir).startsWith("verification-");
  for (const dir of [original?.independentDir, original?.branchDir]) {
    if (!isCopy(dir)) return null;
    required.push(join(dir, ".git", "runs.json"));
  }
  for (const file of [
    "implementation.patch",
    "independent.patch",
    "integration.json",
    "mapping.json",
    "runs.json",
  ])
    required.push(join(archive, ".git", file));
  if (overflow) {
    if (!nonEmpty(overflow)) return null;
    const dir = dirname(dirname(overflow));
    if (!isCopy(dir) || overflow !== join(dir, ".git", "mapping-input.json"))
      return null;
    required.push(overflow);
  }
  for (const path of required.values().drop(1)) recordMode(path);
  return { required, originalPath, initial };
}

export function retrySnapshot(
  { gate: { root, dir: gateDir }, stored, launch }: Prepared,
  tree: string,
) {
  const receipt = objectOf(stored.integration);
  const command = checkCommandOf(root);
  if (
    !command ||
    !receipt ||
    !nonEmpty(receipt.dir) ||
    receipt.tree !== tree ||
    receipt.passed !== true ||
    receipt.outcome !== "review" ||
    !stored.verification ||
    receipt.head !== git(["rev-parse", "HEAD"], root)
  )
    return null;
  try {
    const files: unknown[] = [];
    const directory = join(root, ".rein-records");
    const records: Records = {};
    let ignoredRecords = new Set<string>();
    const buildInfo = join(root, "tsconfig.bun-check.tsbuildinfo");
    let output: [number, string] | undefined;
    const scan = (path: string) => {
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        const entries = readdirSync(path).sort();
        if (path === directory) {
          records.directory = { mode: stat.mode };
          const candidates = entries.map((entry) => join(path, entry));
          if (candidates.length) {
            const ignored = git(
              ["check-ignore", "-z", "--stdin"],
              root,
              process.env,
              candidates.join("\0") + "\0",
            );
            ignoredRecords = new Set(ignored?.split("\0"));
          }
        } else files.push([path, stat.mode]);
        for (const entry of entries)
          if (entry !== ".git") scan(join(path, entry));
      } else if (stat.isSymbolicLink()) {
        const target = realpathSync(path);
        if (!target.startsWith(root + sep))
          throw new Error("External check input");
        files.push([path, target]);
      } else if (stat.isFile() && stat.size <= 256 * 1024 * 1024) {
        const data = readFileSync(path);
        if (
          path === buildInfo &&
          stat.nlink === 1 &&
          !(stat.mode & 0o111) &&
          bunBuildInfo(data, root) &&
          git(["check-ignore", "-q", "--", path], root) !== null
        )
          output = [stat.mode, sha256(data)];
        else if (
          ignoredRecords.has(path) &&
          stat.nlink === 1 &&
          !(stat.mode & 0o111)
        ) {
          const name = basename(path);
          const writer =
            name === "writers.sqlite" && data.length === 8192
              ? writerState(path)
              : undefined;
          if (writer || reinOutput(name, data.toString()))
            records[name] = { mode: stat.mode, digest: sha256(data), writer };
          else files.push([path, stat.mode, sha256(data)]);
        } else files.push([path, stat.mode, sha256(data)]);
      } else throw new Error("Unresolved check input");
    };
    const evidence = retryRecords(receipt.dir, gateDir, receipt.overflow);
    if (!evidence) return null;
    const { required, originalPath, initial } = evidence;
    scan(root);
    for (const path of required) {
      const mode = recordMode(path);
      const data = readFileSync(path);
      if (path === originalPath && !data.equals(initial)) return null;
      files.push([path, mode, sha256(data)]);
    }
    for (const tool of new Set(["bun", command[0]])) {
      const result = runQuiet(
        "sh",
        ["-c", 'command -v "$1"', "retry", tool],
        root,
      );
      if (result.status !== 0) return null;
      scan(realpathSync(result.stdout.trim()));
    }
    const index = git(["ls-files", "--stage", "-z"], root);
    if (index === null) return null;
    const inputs = sha256(
      JSON.stringify([
        launch.issue_digest,
        launch.base,
        stored.agreement_generation,
        stored.verification,
        receipt,
        files,
        index,
        command,
        process.execPath,
        process.versions,
        Object.keys(process.env)
          .sort()
          .map((key) => [key, process.env[key]]),
      ]),
    );
    return {
      inputs,
      records,
      hasOutput: !!output,
      digest: sha256(JSON.stringify([inputs, output, records])),
    };
  } catch {
    return null;
  }
}

export function retryEligible(
  stored: Record<string, unknown>,
  timeout: Record<string, unknown>,
  sameAgreement: boolean,
) {
  return (
    sameAgreement &&
    !!timeout.timed_out &&
    !timeout.changed &&
    timeout.exit_code === null &&
    nonEmpty(timeout.retry_digest) &&
    ![
      "pending_implementation",
      "pending_turn",
      "pending_reread",
      "test_conflict",
      "trial",
    ].some((key) => stored[key])
  );
}

type Snapshot = ReturnType<typeof retrySnapshot>;
export function stableSnapshot(
  before: Snapshot,
  after: Snapshot,
  check: Parameters<typeof stableRecords>[2],
) {
  return (
    !!before &&
    !!after &&
    after.inputs === before.inputs &&
    (!before.hasOutput || after.hasOutput) &&
    stableRecords(before.records, after.records, check)
  );
}
