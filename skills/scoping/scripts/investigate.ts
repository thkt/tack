/// <reference types="node" />
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { readJson } from "../../_lib/gate_record.ts";
import { checkDetailsOf, BRANCH_NAME, fetchBase, objectOf, remoteRepository, repositoryInfoOf } from "../../_lib/repository.ts";

declare const Bun: { YAML: { parse(input: string): unknown } };

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();

function defaultBase() {
  const root = process.cwd();
  const source = remoteRepository(root);
  if ("reason" in source) throw new Error(source.detail);
  const info = repositoryInfoOf(source.repository, root);
  if ("reason" in info) throw new Error(info.detail);
  if (typeof info.defaultBranch !== "string" || !BRANCH_NAME.test(info.defaultBranch)) throw new Error("Missing or invalid default branch.");
  const base = fetchBase(root, info.defaultBranch);
  if (typeof base !== "string") throw new Error(base.detail);
  return base;
}

function triggersOf(base: string, file: string) {
  try {
    const workflow = objectOf(Bun.YAML.parse(git("show", `${base}:${file}`)));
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
  const base = ref ? git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`) : defaultBase();
  const workflows = git("ls-tree", "--full-tree", "-z", "--name-only", base, "--", ".github/workflows/")
    .split("\0").filter(file => /\.ya?ml$/.test(file));
  const triggers = Object.fromEntries(workflows.map(file => [file, triggersOf(base, file)]));
  return { base, workflows, triggers, ...checkDetailsOf(process.cwd(), base) };
}

export function trace(path: string, term: string) {
  const commit = git("--literal-pathspecs", "log", "--follow", "--diff-filter=A", "-1", "--format=%H", "--", path);
  const added = commit ? git("diff-tree", "--root", "--no-commit-id", "--diff-filter=A", "-r", "--name-only", "-z", commit).split("\0").filter(Boolean) : [];
  const grep = ["--literal-pathspecs", "grep", "-I", "--untracked"];
  const matches = spawnSync("git", [...grep, "-n", "-F", "-e", term, "--"], { encoding: "utf8" });
  if (matches.status !== 0 && matches.status !== 1) throw new Error(matches.error?.message || matches.stderr);
  const references = matches.stdout.split("\n").filter(Boolean);
  const facts = { commit: commit || null, added, references };
  let gap: string | undefined;
  if (!references.length) {
    const sample = spawnSync("git", [...grep, "-h", "-m1", "-e", "[^[:space:]]", "--", path], { encoding: "utf8" });
    const known = sample.stdout?.trim().slice(0, 120);
    if (!known || sample.status !== 0 || spawnSync("git", [...grep, "-q", "-F", "-e", known, "--", path]).status !== 0) {
      gap = "Empty reference search could not be verified against a known match.";
    }
  }
  const incomplete = (reason: string) => ({ ...facts, gap: gap ? gap + " " + reason : reason });
  if (!commit) return incomplete("Introduction not found in local history.");
  const source = remoteRepository(process.cwd());
  if ("reason" in source) return incomplete(source.detail);
  try {
    const pulls = JSON.parse(execFileSync("gh", ["api", `repos/${source.repository}/commits/${commit}/pulls`], { encoding: "utf8" }));
    const linked = pulls.map(({ number, html_url, body }: Record<string, unknown>) => {
      const pr = { number, url: html_url, body };
      try {
        const reply = JSON.parse(execFileSync("gh", ["pr", "view", String(number), "--repo", source.repository, "--json", "closingIssuesReferences"], { encoding: "utf8" }));
        if (!Array.isArray(reply?.closingIssuesReferences)) throw new Error("Missing closing Issue references.");
        return { ...pr, issues: reply.closingIssuesReferences };
      } catch (error) {
        return { ...pr, gap: String(error) };
      }
    });
    return { ...facts, pulls: linked, gap };
  } catch (error) {
    return incomplete(String(error));
  }
}

export function packageInfo(name: string) {
  if (!/^(?:@[\w-][\w.-]*\/)?[\w][\w.-]*$/.test(name)) throw new Error("Expected an npm package name.");
  const local = objectOf(readJson(join("node_modules", name, "package.json")));
  const data = JSON.parse(execFileSync("npm", ["view", name, "name", "version", "license", "time", "--json"], { encoding: "utf8" }));
  if (data?.name !== name || typeof data.version !== "string") throw new Error("Unexpected registry response.");
  const installed = local?.name === name ? local.version ?? null : null;
  return { name, installed, latest: data.version, license: data.license ?? null, released: data.time?.[data.version] ?? null };
}
