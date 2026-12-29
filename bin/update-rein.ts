import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function commands(cwd: string) {
  return (command: string, ...args: string[]) =>
    execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, REIN_FULL: undefined, REIN_BASE: undefined },
    }).trim();
}

type Mutant = { mutatorName: string; replacement: string; status: string };

interface ProbeResult {
  classification: { all: string[]; quality: string[]; assurance: string[] };
  selected: string[];
  mutation: string[][];
}

export function probe(home: string, target: string, sha: string): ProbeResult {
  const run = commands(home);
  assert.equal(run("git", "rev-parse", ":rein"), sha);
  assert.equal(run("git", "-C", "rein", "rev-parse", "HEAD"), sha);
  const classification = JSON.parse(
    run("./bin/rein", "classification", "--json"),
  );
  assert(
    classification.all.length > 0 &&
      classification.quality.length > 0 &&
      classification.assurance.length > 0,
  );
  const fixture = commands(target);
  fixture("git", "init", "-q");
  for (const file of [
    "package.json",
    "bun.lock",
    "bunfig.toml",
    ".gitignore",
  ]) {
    copyFileSync(join(home, file), join(target, file));
  }
  mkdirSync(join(target, ".rein"));
  const source = join(target, "value.ts");
  writeFileSync(source, "export const positive = (n: number) => n > 0;\n");
  writeFileSync(
    join(target, ".rein/config.json"),
    JSON.stringify({ runner: "bun", testGlobs: ["*.test.ts"] }),
  );
  writeFileSync(
    join(target, "value.test.ts"),
    `
import { test, expect } from "bun:test";
import { positive } from "./value.ts";
test("boundary", () => {
  expect(positive(0)).toBe(false);
  expect(positive(1)).toBe(true);
});
`,
  );
  writeFileSync(
    join(target, "other.test.ts"),
    'import {test} from "bun:test"; test("other", () => {});',
  );
  fixture("git", "add", ".");
  fixture(
    "git",
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.com",
    "commit",
    "-qm",
    "fixture",
  );
  fixture("bun", "install", "--frozen-lockfile");
  const cli = (...args: string[]) =>
    run("./bin/rein", "--repo", target, ...args);
  appendFileSync(source, "\n");
  cli("affected", "--base", "HEAD");
  appendFileSync(source, "\n");
  const explanation = cli("affected", "--base", "HEAD", "--explain");
  const selected = [...explanation.matchAll(/^選択理由: (.+?) ←/gm)].map(
    (match) => match[1],
  );
  assert.deepEqual(selected, ["value.test.ts"], explanation);
  cli("mutation", "value.ts");
  const report = readFileSync(
    join(target, ".rein/mutator/report/mutation.json"),
    "utf8",
  );
  const mutants: Mutant[] = JSON.parse(report).files["value.ts"].mutants;
  const mutation = mutants
    .map((m) => [m.mutatorName, m.replacement, m.status])
    .sort((a, b) => (a.join() < b.join() ? -1 : a.join() > b.join() ? 1 : 0));
  assert(
    mutation.length > 0 && mutants.every((m) => m.status === "Killed"),
    report,
  );
  return { classification, selected, mutation };
}

function publish(
  home: string,
  remote: string,
  base: string,
  before: string,
  after: string,
  body: string,
) {
  const run = commands(home);
  const branch = `rein/${before}-${after}`;
  const gh = (...args: string[]) =>
    run("gh", "pr", ...args, "--repo", "thkt/tack");
  const existing = gh(
    "list",
    "--state",
    "all",
    "--head",
    branch,
    "--base",
    "main",
    "--json",
    "url",
  );
  if (JSON.parse(existing).length) return existing;
  assert.equal(
    run("git", "ls-remote", remote, "refs/heads/main").split("\t")[0],
    base,
  );
  assert.equal(run("git", "rev-parse", "HEAD"), base);
  assert.equal(run("git", "rev-parse", ":rein"), after);
  assert.equal(run("git", "diff", "--cached", "--name-only"), "rein");
  const title = `[Chore] Rein を ${after.slice(0, 12)} に更新する`;
  if (run("git", "ls-remote", remote, `refs/heads/${branch}`)) {
    run("git", "fetch", remote, `refs/heads/${branch}`);
    assert.equal(run("git", "show", "-s", "--format=%P", "FETCH_HEAD"), base);
    assert.equal(
      run("git", "write-tree"),
      run("git", "rev-parse", "FETCH_HEAD^{tree}"),
    );
  } else {
    run("git", "commit", "-m", title);
    run("git", "push", remote, `HEAD:refs/heads/${branch}`);
  }
  return gh(
    "create",
    "--draft",
    "--head",
    branch,
    "--base",
    "main",
    "--title",
    title,
    "--body",
    body,
  );
}

function update(after: string, option?: string): void {
  assert(
    /^[0-9a-f]{40}$/.test(after) &&
      (!option || option === "--draft") &&
      process.argv.length <= 4,
    "bun run update:rein <full SHA> [--draft]",
  );
  const local = commands(process.cwd());
  const base = local("git", "rev-parse", "HEAD");
  const before = local("git", "rev-parse", "HEAD:rein");
  if (after === before) return console.log(`Already pinned: ${before}`);
  const dir = mkdtempSync(join(tmpdir(), "tack-rein-"));
  try {
    const inspect = (sha: string) => {
      const home = join(dir, sha);
      local("git", "clone", "--quiet", "--no-local", process.cwd(), home);
      const run = commands(home);
      run("git", "checkout", "-q", "--detach", base);
      run("git", "update-index", "--cacheinfo", `160000,${sha},rein`);
      run("git", "submodule", "update", "--init", "--", "rein");
      const result = probe(home, mkdtempSync(join(dir, "target-")), sha);
      console.log(sha, JSON.stringify(result));
      return result;
    };
    const current = inspect(before);
    const candidate = inspect(after);
    assert.deepEqual(candidate, current);
    const { classification, selected, mutation } = current;
    const body = [
      `tack ${base}\n\nRein ${before} → ${after}`,
      `両版で classification --json 一致（quality ${classification.quality.length}、assurance ${classification.assurance.length}）。`,
      `affected は value.ts の変更で ${selected.join(", ")} のみを選択。mutation は両版で同じ ${mutation.length} 件を検出。`,
      `復旧検査は更新後に \`bun run update:rein ${before}\` を実行する。`,
    ].join("\n\n");
    console.log(body);
    if (option)
      console.log(
        publish(
          join(dir, after),
          "https://github.com/thkt/tack.git",
          base,
          before,
          after,
          body,
        ),
      );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) update(process.argv[2], process.argv[3]);
