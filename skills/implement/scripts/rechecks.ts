/// <reference types="node" />
import { spawnSync } from "node:child_process";
import { objectOf, outputOf, type Problem } from "./launch-state.ts";
import { introducedMatches, type Judgment, type Match, runProof } from "./proof.ts";
import { type Found, isInScope, pathOfHeader } from "./scope.ts";
import { type ProofField, proofOf } from "./treatments.ts";

export type RecheckState = "fixed" | "open" | "unrunnable";

export interface Recheck {
  key: string;
  state: RecheckState;
  current: Judgment;
  reason: string;
  in_scope?: Match[];
  out_of_scope?: Match[];
}

const IGNORE_MARK = "ast-grep-ignore";
const COMMENT_STARTS = /\/\/|\/\*|#/;
const SCANNER_FILES = [".ignore", "sgconfig.yml", "sgconfig.yaml", ".gitattributes"];
const DIFF_BUFFER = 256 * 1024 * 1024;

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

const commentsIgnore = (text: string): boolean => {
  const at = text.lastIndexOf(IGNORE_MARK);
  return at >= 0 && COMMENT_STARTS.test(text.slice(0, at));
};

const mayIgnoreMatches = (name: string): boolean => !name.includes(".test.") && !name.includes(".spec.") && !name.endsWith(".md");

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export const suppressionsIn = (diff: string): string[] => {
  const found: string[] = [];
  let path = "";
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      path = pathOfHeader(line);
      inHunk = false;
      if (SCANNER_FILES.includes(nameOf(path))) found.push(`${path} was added, changed, or deleted`);
      continue;
    }
    const hunk = HUNK.exec(line);
    if (hunk !== null) {
      inHunk = true;
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      continue;
    }
    if (!inHunk) continue;
    const name = nameOf(path);
    const text = line.slice(1);
    if (line.startsWith("+")) {
      if ((mayIgnoreMatches(name) && commentsIgnore(text)) || (name === "bunfig.toml" && text.includes("preload"))) {
        found.push(`${path}:${newLine} added ${JSON.stringify(text)}`);
      }
      newLine += 1;
    } else if (line.startsWith("-")) {
      if (name === "bunfig.toml" && text.includes("preload")) found.push(`${path}:${oldLine} removed ${JSON.stringify(text)}`);
      oldLine += 1;
    }
  }
  return found;
};

export const suppressionOf = (root: string, earlier: unknown, now: string): Problem | null => {
  if (typeof earlier !== "string") {
    return { reason: "suppression-unchecked", detail: "The last review round records no tree, so launch.ts cannot read what changed after it." };
  }
  const args = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--text", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", "-U0", earlier, now];
  const diff = spawnSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: DIFF_BUFFER });
  if (diff.status !== 0) {
    return {
      reason: "suppression-unchecked",
      detail: `git diff from the tree ${earlier} of the last review round to the current tree ${now} did not exit with 0: ${outputOf(diff)}`,
    };
  }
  const found = suppressionsIn(diff.stdout);
  if (found.length === 0) return null;
  return {
    reason: "proof-suppressed",
    detail: `After the last review round, the change made what can silence a proof: ${found.join("; ")}.`,
  };
};

export interface Sorted {
  byProof: Record<string, unknown>[];
  byReviews: Record<string, unknown>[];
}

const RERUN_KINDS: readonly unknown[] = ["test", "ast-grep"];

export const sortEarlier = (earlier: Record<string, unknown>[], issueChanged: boolean): Sorted => {
  const byProof: Record<string, unknown>[] = [];
  const byReviews: Record<string, unknown>[] = [];
  for (const entry of earlier) {
    const rerun =
      RERUN_KINDS.includes(objectOf(entry.proof)?.kind) &&
      objectOf(entry.current)?.verdict === "fails" &&
      !(issueChanged && typeof entry.quote === "string" && entry.quote !== "");
    (rerun ? byProof : byReviews).push(entry);
  }
  return { byProof, byReviews };
};

const matchesOf = (judgment: unknown): Match[] => {
  const matches = objectOf(judgment)?.matches;
  return Array.isArray(matches) ? (matches as Match[]) : [];
};

const baseMatchesOf = (base: unknown): Match[] => (objectOf(base)?.verdict === "fails" ? matchesOf(base) : []);

const PASSES_NOW = "The proof that made the finding required now passes on the current tree.";
const INTRODUCED_GONE = "The matches of the proof that the base commit did not have are gone from the current tree.";
const TEST_FAILS_NOW = "The test proof that made the finding required still fails on the current tree.";

const remainingSentence = (remaining: Match[]): string =>
  `The ast-grep proof that made the finding required still has ${remaining.length} match${remaining.length === 1 ? "" : "es"} on the current tree: ${remaining.map(({ file, text }) => `${file}: ${text}`).join("; ")}.`;

const IN_SCOPE_GONE = "The matches of the proof on the changed lines and in the functions that contain them are gone from the current tree.";

const inScopeSentence = (remaining: Match[]): string =>
  `The ast-grep proof that made the finding required still has ${remaining.length} match${remaining.length === 1 ? "" : "es"} on the changed lines or in the functions that contain them, or that the base commit did not have, on the current tree: ${remaining.map(({ file, line, text }) => `${file}:${line}: ${JSON.stringify(text)}`).join("; ")}.`;

const inScopeRecheck = (key: string, entry: Record<string, unknown>, now: Judgment, found: Found): Recheck => {
  if ("failed" in found) {
    return { key, state: "unrunnable", current: now, reason: `launch.ts could not find the changed lines and the functions that contain them: ${found.failed}` };
  }
  const matches = now.verdict === "fails" ? (now.matches ?? []) : [];
  const inScope = matches.filter((match) => isInScope(found.scope, match));
  const introduced = new Set(introducedMatches(baseMatchesOf(entry.base), matches));
  const remaining = matches.filter((match) => introduced.has(match) || inScope.includes(match));
  const split = { in_scope: inScope, out_of_scope: matches.filter((match) => !inScope.includes(match)) };
  if (remaining.length === 0) return { key, state: "fixed", current: now, reason: IN_SCOPE_GONE, ...split };
  return { key, state: "open", current: now, reason: inScopeSentence(remaining), ...split };
};

const isScoped = (entry: Record<string, unknown>): boolean => entry.basis === "in-scope" && Array.isArray(entry.in_scope);

export const recheckOf = async (entry: Record<string, unknown>, now: Judgment, scope: () => Promise<Found>): Promise<Recheck> => {
  const key = String(entry.key);
  if (now.verdict === "unrunnable") return { key, state: "unrunnable", current: now, reason: now.reason };
  if (now.verdict === "passes") return { key, state: "fixed", current: now, reason: PASSES_NOW, ...(isScoped(entry) ? { out_of_scope: [] } : {}) };
  if (objectOf(entry.proof)?.kind === "test") return { key, state: "open", current: now, reason: TEST_FAILS_NOW };
  if (isScoped(entry)) return inScopeRecheck(key, entry, now, await scope());
  const base = baseMatchesOf(entry.base);
  const madeRequired = introducedMatches(base, matchesOf(entry.current)).length > 0;
  const remaining = madeRequired ? introducedMatches(base, now.matches ?? []) : (now.matches ?? []);
  if (remaining.length === 0) return { key, state: "fixed", current: now, reason: INTRODUCED_GONE };
  return { key, state: "open", current: now, reason: remainingSentence(remaining) };
};

export const recheckAll = async (root: string, tree: string, entries: Record<string, unknown>[], scope: () => Promise<Found>): Promise<Recheck[]> => {
  const rechecks: Recheck[] = [];
  for (const entry of entries) {
    const now = await runProof(root, tree, proofOf(entry.proof as ProofField));
    rechecks.push(await recheckOf(entry, now, scope));
  }
  return rechecks;
};
