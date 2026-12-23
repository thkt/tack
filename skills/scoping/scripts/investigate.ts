/// <reference types="node" />
import { promisify } from "node:util";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { readJson } from "../../_lib/gate_record.ts";
import { readBlobs } from "../../_lib/git-blobs.ts";
import {
  checkDetailsFromTree,
  lockfiles,
  BRANCH_NAME,
  fetchBase,
  objectOf,
  remoteRepository,
  repositoryInfoOf,
} from "../../_lib/repository.ts";

declare const Bun: { YAML: { parse(input: string): unknown } };

const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8" }).trimEnd();

function defaultBase() {
  const root = process.cwd();
  const source = remoteRepository(root);
  if ("reason" in source) throw new Error(source.detail);
  const info = repositoryInfoOf(source.repository, root);
  if ("reason" in info) throw new Error(info.detail);
  if (
    typeof info.defaultBranch !== "string" ||
    !BRANCH_NAME.test(info.defaultBranch)
  )
    throw new Error("Missing or invalid default branch.");
  const base = fetchBase(root, info.defaultBranch);
  if (typeof base !== "string") throw new Error(base.detail);
  return base;
}

function triggersOf(content: string) {
  try {
    const workflow = objectOf(Bun.YAML.parse(content.trimEnd()));
    if (!workflow?.on) return { error: "Missing workflow trigger." };
    const conditions: Record<string, unknown> = {};
    for (const [name, job] of Object.entries(objectOf(workflow.jobs) ?? {})) {
      const condition = objectOf(job)?.if;
      if (condition !== undefined) conditions[name] = condition;
    }
    return { on: workflow.on, conditions };
  } catch (error) {
    return { error: String(error) };
  }
}

export function check(ref?: string) {
  const base = ref
    ? git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`)
    : defaultBase();
  const listed = git(
    "ls-tree",
    "--full-tree",
    "-z",
    base,
    "--",
    ".github/workflows/",
    "package.json",
    ...lockfiles,
  );
  const files = new Map<string, string>();
  for (const entry of listed.split("\0")) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    const [, type, id] = entry.slice(0, tab).split(" ");
    if (type === "blob") files.set(entry.slice(tab + 1), id);
  }
  const workflows = files
    .entries()
    .filter(
      ([file]) =>
        file.startsWith(".github/workflows/") && /\.ya?ml$/.test(file),
    )
    .toArray();
  const manifest = files.get("package.json");
  const ids = new Set(workflows.map(([, id]) => id));
  if (manifest) ids.add(manifest);
  const blobs = readBlobs(process.cwd(), ids);
  const triggers = Object.fromEntries(
    workflows.map(([file, id]) => [file, triggersOf(blobs.get(id)!)]),
  );
  return {
    base,
    workflows: workflows.map(([file]) => file),
    triggers,
    ...checkDetailsFromTree(files, manifest && blobs.get(manifest)),
  };
}

interface Trace {
  commit: string | null;
  added: string[];
  references: string[];
  gap?: string;
  pulls?: {
    number: unknown;
    url: unknown;
    body: unknown;
    issues?: unknown[];
    gap?: string;
  }[];
}

const execute = promisify(execFile);
export async function trace(pairs: string[]) {
  const paths = new Map<string, string>();
  const terms = new Map<string, string[]>();
  const queries = [];
  for (let i = 0; i < pairs.length; i += 2) {
    const path = pairs[i],
      term = pairs[i + 1];
    const commit = paths.get(path) ?? introduction(path);
    paths.set(path, commit);
    const references = terms.get(term) ?? referencesOf(term);
    terms.set(term, references);
    queries.push({
      commit: commit || null,
      references,
      gap: references.length ? undefined : absenceGap(path),
    });
  }
  const commits = [...new Set(paths.values())].filter(Boolean);
  const histories = new Map<string, Awaited<ReturnType<typeof historyOf>>>();
  for (let i = 0; i < commits.length; i += 2) {
    await Promise.all(
      commits.slice(i, i + 2).map(async (commit) => {
        histories.set(
          commit,
          await historyOf(commit, commits.length === 1 ? 4 : 2),
        );
      }),
    );
  }
  const results = queries.map(({ commit, references, gap }) => {
    const history = commit
      ? histories.get(commit)!
      : { added: [], gap: "Introduction not found in local history." };
    return {
      ...history,
      commit,
      references,
      gap: [gap, history.gap].filter(Boolean).join(" ") || undefined,
    };
  });
  return results.length === 1 ? results[0] : results;
}

const introduction = (path: string) =>
  git(
    "--literal-pathspecs",
    "log",
    "--follow",
    "--diff-filter=A",
    "-1",
    "--format=%H",
    "--",
    path,
  );
const grep = ["--literal-pathspecs", "grep", "-I", "--untracked"];
function referencesOf(term: string) {
  const matches = spawnSync(
    "git",
    [...grep, "--threads=4", "-n", "-F", "-e", term, "--"],
    { encoding: "utf8" },
  );
  if (matches.status !== 0 && matches.status !== 1)
    throw new Error(matches.error?.message || matches.stderr);
  return matches.stdout.split("\n").filter(Boolean);
}
function absenceGap(path: string) {
  const probe = [...grep, "--threads=1"];
  const sample = spawnSync(
    "git",
    [...probe, "-h", "-m1", "-e", "[^[:space:]]", "--", path],
    { encoding: "utf8" },
  );
  const known = sample.stdout?.trim().slice(0, 120);
  if (
    !known ||
    sample.status !== 0 ||
    spawnSync("git", [...probe, "-q", "-F", "-e", known, "--", path]).status !==
      0
  ) {
    return "Empty reference search could not be verified against a known match.";
  }
}
async function historyOf(
  commit: string,
  limit: number,
): Promise<Pick<Trace, "added" | "pulls" | "gap">> {
  const added = git(
    "diff-tree",
    "--root",
    "--no-commit-id",
    "--diff-filter=A",
    "-r",
    "--name-only",
    "-z",
    commit,
  )
    .split("\0")
    .filter(Boolean);
  const incomplete = (gap: string) => ({ added, gap });
  const source = remoteRepository(process.cwd());
  if ("reason" in source) return incomplete(source.detail);
  try {
    const { stdout } = await execute(
      "gh",
      [
        "api",
        `repos/${source.repository}/commits/${commit}/pulls`,
        "--paginate",
        "--slurp",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    const pages = JSON.parse(stdout);
    if (!Array.isArray(pages) || !pages.every(Array.isArray))
      throw new Error("Invalid pull request pages.");
    const pulls = [
      ...new Map(pages.flat().map((pr) => [pr?.number, pr ?? {}])).values(),
    ];
    const lookup = async ({
      number,
      html_url,
      body,
    }: Record<string, unknown>) => {
      const pr = { number, url: html_url, body };
      try {
        if (!Number.isSafeInteger(number) || Number(number) < 1)
          throw new Error("Invalid pull request number.");
        const { stdout } = await execute(
          "gh",
          [
            "pr",
            "view",
            String(number),
            "--repo",
            source.repository,
            "--json",
            "closingIssuesReferences",
          ],
          { encoding: "utf8" },
        );
        const reply = JSON.parse(stdout);
        if (!Array.isArray(reply?.closingIssuesReferences))
          throw new Error("Missing closing Issue references.");
        return { ...pr, issues: reply.closingIssuesReferences };
      } catch (error) {
        return { ...pr, gap: String(error) };
      }
    };
    const linked: NonNullable<Trace["pulls"]> = [];
    for (let i = 0; i < pulls.length; i += limit)
      linked.push(
        ...(await Promise.all(pulls.slice(i, i + limit).map(lookup))),
      );
    return { added, pulls: linked };
  } catch (error) {
    return incomplete(String(error));
  }
}

export function packageInfo(name: string) {
  if (!/^(?:@[\w-][\w.-]*\/)?[\w][\w.-]*$/.test(name))
    throw new Error("Expected an npm package name.");
  const local = objectOf(readJson(join("node_modules", name, "package.json")));
  const data = JSON.parse(
    execFileSync(
      "npm",
      ["view", name, "name", "version", "license", "time", "--json"],
      { encoding: "utf8" },
    ),
  );
  if (data?.name !== name || typeof data.version !== "string")
    throw new Error("Unexpected registry response.");
  const installed = local?.name === name ? (local.version ?? null) : null;
  return {
    name,
    installed,
    latest: data.version,
    license: data.license ?? null,
    released: data.time?.[data.version] ?? null,
  };
}
