#!/usr/bin/env bun
/// <reference types="node" />
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const [command, ...args] = process.argv.slice(2);
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const sha256 = /^[a-f0-9]{64}$/;
const lens = /^refactor\/sweep-(async|state|modules|defense|dead|tests|suppressions|races)$/;
const separator = args.indexOf("--", 2);
const valid = (command === "inspect" && (args.length === 0 || (args.length === 2 && objectId.test(args[1])))) ||
  (command === "start" && args.length === 1 && lens.test(args[0])) ||
  (command === "check" && separator >= 2 && separator < args.length - 1 && sha256.test(args[0]) && objectId.test(args[1])) ||
  (command === "tree" && args.length >= 3 && sha256.test(args[0]) && objectId.test(args[1])) ||
  (command === "publish" && args.length >= 7 && sha256.test(args[0]) &&
    objectId.test(args[1]) && objectId.test(args[2]) && sha256.test(args[5]));
if (!valid || args.includes("")) {
  console.error("Usage: publish.ts inspect [BRANCH BASE] | start BRANCH | check TARGET BASE [FILE...] -- COMMAND [ARG...] | tree TARGET BASE FILE... | publish TARGET BASE TREE SUBJECT BODY_FILE BODY_DIGEST FILE...");
  process.exit(2);
}

const checkEnv = { ...process.env };
process.env.GIT_NO_REPLACE_OBJECTS = "1";

const progress: { stage: string; worktree?: string; branch?: string; attemptedBranch?: string; commit?: string; url?: string } = { stage: command };
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const inside = (path: string) => path !== ".." && !path.startsWith(`..${sep}`);

function requireMatch(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new Error(detail);
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function run(file: string, argv: string[], input?: string, env = process.env) {
  const separator = argv.indexOf("--");
  const nulDelimited = argv.slice(0, separator < 0 ? argv.length : separator).includes("-z");
  const result = spawnSync(file, argv, nulDelimited ? { input, env, maxBuffer: 64 * 1024 * 1024 } : { input, env });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOBUFS") {
    throw new Error(`${result.error} (output truncated)\n${result.stderr ?? ""}${result.stdout ?? ""}`);
  }
  if (result.error) throw result.error;
  requireMatch(result.status === 0, `${file} ${argv[0]} failed: ${result.stderr}${result.stdout}`);
  const stdout = nulDelimited ? utf8.decode(result.stdout) : result.stdout.toString();
  return { stdout, stderr: result.stderr.toString() };
}

const git = (...argv: string[]) => run("git", argv).stdout.replace(/\n$/, "");
const gh = (...argv: string[]) => JSON.parse(run("gh", argv).stdout);

function destination() {
  requireMatch(!process.env.GH_HOST || process.env.GH_HOST === "github.com", "Expected github.com");
  const { nameWithOwner: repository, id, defaultBranchRef, url: repoUrl } = gh("repo", "view", "--json", "nameWithOwner,id,defaultBranchRef,url");
  const defaultBranch = defaultBranchRef?.name;
  requireMatch(typeof repository === "string" && typeof id === "string" && id && typeof defaultBranch === "string" && defaultBranch, "Incomplete gh repository");
  requireMatch(repoUrl === `https://github.com/${repository}`, "Expected the canonical github.com repository URL");
  const fetchUrls = git("remote", "get-url", "--all", "origin").split("\n");
  const pushUrls = git("remote", "get-url", "--push", "--all", "origin").split("\n");
  for (const url of [...fetchUrls, ...pushUrls]) {
    const name = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url)?.[1];
    requireMatch(name?.toLowerCase() === repository.toLowerCase(), "origin does not match gh");
  }
  const identity = { repository, id, defaultBranch };
  const ref = `refs/heads/${defaultBranch}`;
  const remote = git("ls-remote", "--symref", "origin", "HEAD", ref).split("\n");
  const base = remote.find((line) => line.endsWith(`\t${ref}`))?.split("\t")[0];
  requireMatch(base && remote.includes(`ref: ${ref}\tHEAD`) && remote.includes(`${base}\tHEAD`), "Unknown default branch on origin");
  return { ...identity, base, pushUrls };
}

function binding(origin: ReturnType<typeof destination>, worktree: string, branch: string) {
  const { repository, id, defaultBranch, base } = origin;
  const values = { repository, id, defaultBranch, base, worktree, branch };
  return { ...values, target: digest(JSON.stringify(values)) };
}

function worktrees() {
  const fields = git("worktree", "list", "--porcelain", "-z").split("\0");
  return {
    roots: fields.filter((line) => line.startsWith("worktree ")).map((line) => line.slice(9)),
    branches: fields.filter((line) => line.startsWith("branch ")).map((line) => line.slice(7)),
  };
}

function checkHead(branch: string, base: string) {
  const head = git("rev-parse", "--verify", "HEAD");
  if (head !== base) progress.commit = head;
  requireMatch(lens.test(branch.replace(/-(?:[2-9]|[1-9]\d+)$/, "")), "Expected a sweep branch");
  const ref = optionalGit("symbolic-ref", "--quiet", "HEAD");
  progress.branch = ref.replace(/^refs\/heads\//, "") || undefined;
  requireMatch(ref === `refs/heads/${branch}` && head === base,
    "Branch or HEAD changed");
}

function start(requested: string) {
  git("symbolic-ref", "HEAD");
  const origin = destination();
  requireMatch(git("rev-parse", "--verify", "HEAD") === origin.base, "HEAD differs from origin");
  progress.stage = "worktree";
  const { roots, branches } = worktrees();
  const branch = availableBranch(requested, branches);
  const root = realpathSync.native(git("rev-parse", "--show-toplevel"));
  const outer = roots.filter((path) => inside(relative(path, root))).sort((a, b) => a.length - b.length)[0];
  requireMatch(outer && dirname(outer) !== outer, "Cannot locate a directory outside the repository");
  const worktree = mkdtempSync(join(dirname(outer), "sweep-"));
  progress.worktree = worktree;
  function checkCheckoutAfter(action: () => void) {
    let actual: string | undefined;
    let head: string | undefined;
    try {
      action();
    } finally {
      const repo = ["--git-dir", join(worktree, ".git")];
      const current = spawnSync("git", [...repo, "branch", "--show-current"], { encoding: "utf8" });
      const tip = spawnSync("git", [...repo, "rev-parse", "--verify", "HEAD"], { encoding: "utf8" });
      if (tip.status === 0) head = tip.stdout.replace(/\n$/, "");
      if (head && head !== origin.base) progress.commit = head;
      if (current.status === 0) actual = current.stdout.replace(/\n$/, "") || undefined;
      progress.branch = actual;
      if (current.status !== 0 && spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0) progress.branch = branch;
    }
    requireMatch(actual === branch && head === origin.base,
      `Unexpected worktree checkout: expected ${branch} at ${origin.base}`);
  }
  checkCheckoutAfter(() => git("worktree", "add", "-b", branch, worktree, origin.base));
  checkCheckoutAfter(() => checkedTree(worktree, origin.base, []));
  return binding(origin, realpathSync.native(worktree), branch);
}

function verify(target: string, base: string) {
  const worktree = realpathSync.native(git("rev-parse", "--show-toplevel"));
  progress.worktree = worktree;
  const branch = git("branch", "--show-current");
  if (branch) progress.branch = branch;
  checkHead(branch, base);
  requireMatch(git("rev-parse", "--absolute-git-dir") !== git("rev-parse", "--path-format=absolute", "--git-common-dir") &&
    worktrees().roots.includes(worktree), "Expected a linked worktree");
  const origin = binding(destination(), worktree, branch);
  requireMatch(origin.target === target && origin.base === base, "Worktree, branch, destination or BASE changed");
  return origin;
}

function snapshot({ branch, base, worktree: root }: ReturnType<typeof verify>, files: string[]) {
  requireMatch(git("cat-file", "-t", base) === "commit", "Invalid BASE");
  const missing = new Set<string>();
  const paths = files.map((file) => {
    const parts = file.split(sep);
    let parent = isAbsolute(file) ? sep : process.cwd();
    for (const [index, part] of parts.slice(0, -1).entries()) {
      parent = resolve(parent, part);
      const entry = lstatSync(parent, { throwIfNoEntry: false });
      requireMatch(entry ? entry.isDirectory() : !parts.slice(index + 1).includes(".."), `Invalid parent directory: ${file}`);
    }
    const absolute = resolve(file);
    const path = relative(root, absolute);
    requireMatch(path && inside(path), `Expected a repository file: ${file}`);
    const entry = lstatSync(absolute, { throwIfNoEntry: false });
    requireMatch(!entry?.isDirectory(), `Expected a repository file: ${file}`);
    if (!entry) missing.add(path);
    return path;
  });
  if (missing.size) {
    const directories = git(...fileOptions(root), "ls-tree", "-d", "-t", "-z", "--name-only", base, "--", ...missing);
    for (const directory of directories.split("\0")) {
      requireMatch(!missing.has(directory), `Expected a repository file: ${directory}`);
    }
  }
  const tree = checkedTree(root, base, paths);
  checkHead(branch, base);
  return { root, paths, tree };
}

const fileSettings = ["-c", "core.fileMode=true", "-c", "core.symlinks=true", "-c", "core.ignoreCase=false"];
const statusOptions = ["-uall", "--ignore-submodules=none"];

const statusScript = fileURLToPath(new URL("./git-sweep-status", import.meta.url));
const statusArgs = ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--no-renames", ...statusOptions];

function entries(file: string, args: string[], env = process.env) {
  const result = run(file, args, undefined, env);
  requireMatch(!result.stderr, `Cannot inspect changes: ${result.stderr}`);
  return result.stdout.split("\0").filter(Boolean);
}

function inspect(branch?: string, base?: string) {
  const excluded = new Map<string, { path: string; index?: string; head?: string; flag?: string }>();
  const options = fileOptions(git("rev-parse", "--show-toplevel"));
  for (const entry of entries("git", [...options, ...statusArgs])) {
    const path = entry.slice(3);
    excluded.set(path, { path, index: entry.slice(0, 2) });
  }
  for (const entry of entries(statusScript, ["-z"])) {
    const path = entry.slice(3);
    excluded.set(path, { ...excluded.get(path), path, head: entry.slice(0, 2) });
  }
  for (const entry of entries("git", [...options, "--no-optional-locks", "ls-files", "-v", "-z", "--full-name"])) {
    if (!/^[a-zS] /.test(entry)) continue;
    const path = entry.slice(2);
    const flag = entry[0].toUpperCase() === "S" ? "skip-worktree" : "assume-unchanged";
    requireMatch(!branch, `${flag}: ${path}`);
    excluded.set(path, { ...excluded.get(path), path, flag });
  }
  if (branch && base) checkHead(branch, base);
  return { excluded: [...excluded.values()] };
}

function fileOptions(root: string) {
  return ["-C", root, "--literal-pathspecs", ...fileSettings];
}

function checkedTree(root: string, base: string, paths: string[]) {
  const allowed = new Set(paths);
  const literal = fileOptions(root);
  function checkChanges(options: string[], env = process.env) {
    for (const entry of entries("git", [...options, ...statusArgs], env)) {
      requireMatch(allowed.has(entry.slice(3)), `Unlisted change: ${entry}`);
      requireMatch(!env.GIT_INDEX_FILE || entry[1] === " ", `Worktree differs from staged change: ${entry}`);
    }
  }
  checkChanges(literal);
  const dir = mkdtempSync(join(git("-C", root, "rev-parse", "--absolute-git-dir"), "sweep-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
    const options = [...literal, "-c", "core.ignoreStat=false", "-c", "core.sparseCheckout=false", "-c", "core.fsmonitor=false", "-c", "core.splitIndex=false"];
    const index = (...argv: string[]) => run("git", [...options, ...argv], undefined, env).stdout;
    index("read-tree", base);
    let tree: string | undefined;
    if (paths.length) {
      index("add", "-A", "--", ...paths);
      const changes = index("diff", "--cached", "--no-renames", "--name-only", "-z", base, "--").split("\0").filter(Boolean);
      requireMatch(changes.length && changes.every((path) => allowed.has(path)), "Empty change or paths outside the file list");
      tree = index("write-tree").trim();
    }
    for (const entry of entries("git", [...options, "ls-files", "--stage", "-z"], env)) {
      if (!entry.startsWith("160000 ")) continue;
      const path = entry.slice(entry.indexOf("\t") + 1);
      const nested = join(root, path);
      if (!lstatSync(join(nested, ".git"), { throwIfNoEntry: false })) {
        const empty = { ...process.env, GIT_INDEX_FILE: join(dir, "empty") };
        const files = run("git", [...options, "ls-files", "--others", "--exclude-standard", "-z", "--", path], undefined, empty);
        requireMatch(!files.stderr, `Cannot inspect submodule ${path}: ${files.stderr}`);
        requireMatch(!files.stdout, `Unlisted files in uninitialized submodule: ${path}`);
        continue;
      }
      const expected = entry.split(" ")[1];
      requireMatch(git("-C", nested, "rev-parse", "--verify", "HEAD") === expected, `Submodule HEAD changed: ${path}`);
      try {
        checkedTree(nested, expected, []);
      } catch (error) {
        throw new Error(`Submodule ${path}: ${error}`);
      }
    }
    checkChanges(literal);
    checkChanges(options, env);
    return tree;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function availableBranch(branch: string, checkedOut: string[]) {
  const local = git("for-each-ref", "--format=%(refname)", "refs/heads").split("\n");
  const tracking = git("for-each-ref", "--format=%(if)%(symref)%(then)%(else)refs/heads/%(refname:strip=3)%(end)", "refs/remotes/origin").split("\n");
  const remote = git("ls-remote", "--heads", "origin").split("\n").map((line) => line.split("\t")[1]);
  const ref = `refs/heads/${branch}`;
  const parent = ref.slice(0, ref.lastIndexOf("/"));
  const depth = ref.split("/").length;
  const taken = new Set([...local, ...checkedOut, ...tracking, ...remote].map((name) => name?.split("/", depth).join("/")));
  requireMatch(!taken.has(parent), `Existing ${parent} blocks all sweep branches`);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? branch : `${branch}-${n}`;
    const name = `refs/heads/${candidate}`;
    if (taken.has(name)) continue;
    const lookup = spawnSync("git", ["show-ref", "--exists", name], { encoding: "utf8" });
    if (lookup.status === 2) return candidate;
    requireMatch(lookup.status === 0, `Cannot check ${name}: ${lookup.error ?? lookup.stderr}`);
  }
}

function optionalGit(...args: string[]) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status === 1 && !result.stderr) return "";
  requireMatch(result.status === 0, `git ${args[0]} failed: ${result.error ?? result.stderr}`);
  return result.stdout.replace(/\n$/, "");
}

function checkTracking(branch: string) {
  const ref = `refs/heads/${branch}`;
  const expected = `refs/remotes/origin/${branch}`;
  requireMatch(!git("for-each-ref", "--format=%(refname)", expected), `Tracking ref already exists: ${expected}`);
  const mappings = optionalGit("config", "--null", "--get-all", "remote.origin.fetch");
  for (const spec of mappings.split("\0")) {
    const [source, target] = spec.replace(/^\+/, "").split(":");
    if (!target) continue;
    let tracking = target;
    if (source.includes("*")) {
      const [prefix, suffix] = source.split("*");
      if (!ref.startsWith(prefix) || !ref.endsWith(suffix) || ref.length < prefix.length + suffix.length) continue;
      tracking = target.replace("*", ref.slice(prefix.length, ref.length - suffix.length));
    } else if (source !== ref) continue;
    const local = optionalGit("symbolic-ref", "--quiet", "--", tracking) || tracking;
    requireMatch(tracking === expected && local === expected,
      `Pushing ${ref} would update ${tracking} (resolved to ${local}) instead of ${expected}`);
  }
}

function checkIndex(root: string, paths: string[], base: string, tree: string) {
  const differing = (revision: string) => new Set(git(...fileOptions(root), "diff", "--cached", "--no-renames",
    "--ignore-submodules=none", "--name-only", "-z", revision, "--", ...paths).split("\0"));
  const staged = differing(base);
  const unreviewed = differing(tree);
  for (const path of paths) {
    requireMatch(!staged.has(path) || !unreviewed.has(path), `Staged version differs from BASE and reviewed tree: ${path}`);
  }

  const selected = new Set(paths);
  const parents = new Set<string>();
  for (const path of paths) {
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) parents.add(path.slice(0, i));
  }
  for (const entry of entries("git", ["-C", root, "ls-files", "-z"])) {
    if (selected.has(entry)) continue;
    requireMatch(!parents.has(entry), `Unlisted staged parent: ${entry}`);
    for (let i = entry.indexOf("/"); i >= 0; i = entry.indexOf("/", i + 1)) {
      requireMatch(!selected.has(entry.slice(0, i)), `Unlisted staged descendant: ${entry}`);
    }
  }
}

function commitGuard(base: string, ref: string) {
  const command = `guard() {
    [ "$1" = prepared ] || exit 0
    while read -r old new target; do
      if [ "$old" = "${base}" ] && [ "$target" != "${ref}" ]; then
        echo "Refusing commit to $target instead of ${ref}" >&2
        exit 1
      fi
    done
  }; guard`;
  const config = ["-c", "hook.sweep-guard.event=reference-transaction", "-c", "hook.sweep-guard.command=" + command];
  requireMatch(git(...config, "hook", "list", "reference-transaction").split("\n").includes("sweep-guard"), "Commit guard unavailable");
  return config;
}

function draft(repository: string, base: string, head: string, commit: string, title: string, body: string) {
  progress.stage = "pr";
  const api = ["api", "--hostname", "github.com"];
  const endpoint = `repos/${repository}/pulls`;
  const owner = repository.split("/")[0];
  const open = gh(...api, "-X", "GET", endpoint, "-f", "state=open", "-f", `head=${owner}:${head}`);
  if (Array.isArray(open) && open.length) progress.url = open[0]?.html_url;
  requireMatch(Array.isArray(open) && !open.length, "Cannot confirm absence of an open PR");
  const input = JSON.stringify({ base, head, title, body, draft: true });
  const created = JSON.parse(run("gh", [...api, "-X", "POST", endpoint, "--input", "-"], input).stdout);
  const url = created.html_url;
  if (typeof url === "string") progress.url = url;
  requireMatch(Number.isSafeInteger(created.number) && created.number > 0 && url === `https://github.com/${repository}/pull/${created.number}`, "Unknown PR creation result");
  progress.stage = "verify";
  const pr = gh(...api, `${endpoint}/${created.number}`);
  requireMatch(pr.html_url === url && pr.base?.repo?.full_name === repository && pr.base.ref === base &&
    pr.head?.repo?.full_name === repository && pr.head.ref === head && pr.head.sha === commit &&
    pr.draft === true && pr.state === "open" && pr.title === title && pr.body === body, "Draft PR differs from the reviewed change");
  return { commit, url, created: true };
}

function recordCommit(ref: string, base: string) {
  const commit = optionalGit("rev-parse", "--verify", "--quiet", ref);
  const head = optionalGit("rev-parse", "--verify", "--quiet", "HEAD");
  if (commit && commit !== base) {
    progress.commit = commit;
  } else if (head && head !== base) {
    progress.commit = head;
  }
  return { commit, head };
}

function verifyCommit(ref: string, base: string, tree: string, message: string) {
  const { commit, head } = recordCommit(ref, base);
  const actual = optionalGit("symbolic-ref", "--quiet", "HEAD");
  requireMatch(commit && actual === ref && head === commit,
    `Commit branch changed: expected ${ref} at ${commit || "missing"}, found ${actual || "detached HEAD"} at ${head || "missing"}`);
  const raw = execFileSync("git", ["cat-file", "commit", commit], { stdio: "pipe" });
  const separator = raw.indexOf("\n\n");
  requireMatch(separator > 0, "Missing commit header separator");
  const headers = raw.toString("utf8", 0, separator).split("\n");
  const parents = headers.filter((line) => line.startsWith("parent "));
  requireMatch(parents.length === 1 && parents[0] === `parent ${base}`, `Expected only parent ${base}, got ${parents}`);
  requireMatch(headers[0] === `tree ${tree}`, `Expected tree ${tree}, got ${headers[0]}`);
  requireMatch(headers.every((line) => !line.startsWith("encoding ") || /^encoding utf-?8$/i.test(line)), "Unexpected commit encoding");
  requireMatch(raw.subarray(separator + 2).equals(Buffer.from(message, "utf8")), "Commit message changed");
  return commit;
}

function publish([target, base, tree, subject, bodyFile, bodyDigest, ...files]: string[]) {
  progress.stage = "preflight";
  const origin = verify(target, base);
  const { worktree, branch } = origin;
  requireMatch(/^\[(bug|chore|docs|feature)\] \S[^\r\n]*$/i.test(subject), "Invalid subject");
  const { root, paths, tree: actual } = snapshot(origin, files);
  requireMatch(actual === tree, "Checked tree changed");
  const path = realpathSync.native(bodyFile);
  requireMatch(worktrees().roots.every((dir) => !inside(relative(dir, path))) && lstatSync(path).isFile(), "Expected body file outside repository");
  const bytes = readFileSync(path);
  requireMatch(digest(bytes) === bodyDigest, "Body digest mismatch");
  const body = utf8.decode(bytes);
  requireMatch(body.trim(), "Empty body");
  requireMatch(!body.includes("\0"), "Body contains NUL");
  const message = `${subject}\n\n${body}\n`;

  progress.stage = "commit";
  const ref = `refs/heads/${branch}`;
  const guard = commitGuard(base, ref);
  checkHead(branch, base);
  const literal = fileOptions(root);
  const present = paths.filter((file) => lstatSync(join(root, file), { throwIfNoEntry: false }));
  checkIndex(root, paths, base, tree);
  if (present.length) {
    git(...literal, "add", "--", ...present);
    requireMatch(checkedTree(root, base, paths) === tree, "Checked tree changed during staging");
    checkIndex(root, paths, base, tree);
  }
  checkHead(branch, base);
  let result;
  try {
    result = run("git", [...literal, ...guard, "-c", "i18n.commitEncoding=UTF-8", "commit", "--only", "--cleanup=verbatim", "-F", "-", "--", ...paths], message);
  } catch (error) {
    try {
      recordCommit(ref, base);
    } catch (inspection) {
      throw new Error(`${error}\nCannot inspect commit: ${inspection}`);
    }
    throw error;
  }
  const output = result.stderr + result.stdout;
  let commit: string;
  try {
    commit = verifyCommit(ref, base, tree, message);
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}: ${output}`);
  }

  progress.stage = "push";
  const current = destination();
  requireMatch(binding(current, worktree, branch).target === target && current.base === base, "Target or BASE changed during commit");
  checkTracking(branch);
  const refspec = `${commit}^{commit}:${ref}`;
  const transport = "sweep-" + randomUUID();
  const config = ["-c", `remote.${transport}.url=${current.pushUrls[0]}`,
    ...current.pushUrls.flatMap((url) => ["-c", `remote.${transport}.pushurl=${url}`])];
  const targets = git(...config, "remote", "-v").split("\n").filter((line) => line.startsWith(transport + "\t") && line.endsWith(" (push)"));
  requireMatch(targets.length === current.pushUrls.length && targets.every((line, i) => line === `${transport}\t${current.pushUrls[i]} (push)`),
    "Push URLs changed");
  progress.attemptedBranch = branch;
  const push = git(...config, "push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no", `--force-with-lease=${ref}:`, transport, refspec);
  const results = push.split("\n").filter((line) => line.includes("\t"));
  requireMatch(results.length === current.pushUrls.length && results.every((line) => line.startsWith(`*\t${refspec}\t`)),
    `New remote branch unconfirmed: ${push}`);
  const matches = git("ls-remote", "origin", ref).split("\n").filter((line) => line.split("\t")[1] === ref);
  requireMatch(matches.length === 1 && matches[0] === `${commit}\t${ref}`, `New remote branch unconfirmed: ${push}`);
  const pr = draft(origin.repository, origin.defaultBranch, branch, commit, subject, body);
  const localBranch = git("-C", worktree, "branch", "--show-current");
  return { worktree, branch: localBranch || null, remoteBranch: localBranch === branch ? undefined : branch, ...pr };
}

function execute() {
  if (command === "inspect") return inspect(...args);
  if (command === "start") return start(args[0]);
  if (command === "publish") return publish(args);
  const [target, base, ...files] = command === "check" ? args.slice(0, separator) : args;
  const treeOf = () => snapshot(verify(target, base), files).tree ?? git("rev-parse", `${base}^{tree}`);
  const tree = treeOf();
  if (command === "check") {
    const [file, ...argv] = args.slice(separator + 1);
    const result = spawnSync(file, argv, { cwd: progress.worktree, env: checkEnv, stdio: ["ignore", 2, 2] });
    requireMatch(treeOf() === tree, "Checked tree changed during check");
    requireMatch(result.status !== null, `Check interrupted: ${result.error ?? result.signal}`);
    if (result.status !== 0) {
      progress.stage = "command";
      throw new Error(`Check exited ${result.status}`);
    }
  }
  return { tree };
}

const override = ["GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"].find((name) => process.env[name] !== undefined);
try {
  requireMatch(!override, `Unset ${override} before running sweep`);
  const result = execute();
  console.log(JSON.stringify({ ok: true, ...result }));
} catch (error) {
  let detail = String(error);
  if (command !== "start" && progress.worktree) {
    try {
      progress.branch = git("-C", progress.worktree, "branch", "--show-current") || undefined;
      const head = optionalGit("rev-parse", "--verify", "--quiet", "HEAD");
      if (head && head !== args[1]) progress.commit ??= head;
    } catch (inspection) {
      progress.branch = undefined;
      detail += `\nCannot verify local branch: ${inspection}`;
    }
  }
  const reports: string[] = [];
  function appendStatus(label: string, command: string, args: string[]) {
    const result = spawnSync(command, args, { cwd: progress.worktree, encoding: "utf8" });
    if (result.stdout) reports.push(`${label}:\n${result.stdout}`);
    else if (result.status === 0 && !result.stderr) reports.push(`${label}: clean`);
    if (result.status !== 0 || result.stderr) {
      detail += `\nCannot verify ${label}: ${result.error ?? (result.stderr || result.signal || result.status)}`;
    }
  }
  if (!override) {
    appendStatus("local index status", "git", [...fileSettings, "--no-optional-locks", "status", "--short", "--branch", ...statusOptions]);
    appendStatus("worktree changes against HEAD", statusScript, []);
  }
  const status = override ? undefined : reports.join("\n");
  console.log(JSON.stringify({ ok: false, ...progress, reason: `${progress.stage}-failed`, detail, status }));
  process.exitCode = 1;
}
