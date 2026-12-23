/// <reference types="node" />
import {
  nonEmpty,
  recoverWith,
  objectOf,
  type Problem,
} from "./launch-state.ts";
import {
  introducedMatches,
  isTestName,
  type Judgment,
  type Match,
  type ReviewProof,
} from "./proof.ts";
import { diffOf, type Found, pathOfHeader, splitByScope } from "./scope.ts";
import { type ProofField, proofOf } from "./treatments.ts";

type RecheckState = "fixed" | "open" | "unrunnable";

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
const SCANNER_FILES = [
  ".ignore",
  "sgconfig.yml",
  "sgconfig.yaml",
  ".gitattributes",
];

const commentsIgnore = (text: string): boolean => {
  const at = text.lastIndexOf(IGNORE_MARK);
  return at >= 0 && COMMENT_STARTS.test(text.slice(0, at));
};

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

const suppressionsIn = (diff: string): string[] => {
  const found: string[] = [];
  let path = "";
  let checkIgnore = true;
  let bunfig = false;
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      path = pathOfHeader(line);
      const name = path.slice(path.lastIndexOf("/") + 1);
      checkIgnore = !isTestName(name) && !name.endsWith(".md");
      bunfig = name === "bunfig.toml";
      inHunk = false;
      if (SCANNER_FILES.includes(name))
        found.push(`${path} was added, changed, or deleted`);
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
    const text = line.slice(1);
    if (line.startsWith("+")) {
      if (
        (checkIgnore && commentsIgnore(text)) ||
        (bunfig && text.includes("preload"))
      ) {
        found.push(`${path}:${newLine} added ${JSON.stringify(text)}`);
      }
      newLine += 1;
    } else if (line.startsWith("-")) {
      if (bunfig && text.includes("preload"))
        found.push(`${path}:${oldLine} removed ${JSON.stringify(text)}`);
      oldLine += 1;
    }
  }
  return found;
};

export const suppressionOf = (
  root: string,
  earlier: unknown,
  now: string,
): Problem | null => {
  if (typeof earlier !== "string") {
    return {
      reason: "suppression-unchecked",
      detail:
        "The last review round records no tree, so launch.ts cannot read what changed after it.",
    };
  }
  const diff = diffOf(root, earlier, now);
  if (typeof diff !== "string")
    return { reason: "suppression-unchecked", detail: diff.failed };
  const found = suppressionsIn(diff);
  if (found.length === 0) return null;
  return {
    reason: "proof-suppressed",
    next: recoverWith(
      root,
      "fresh",
      "証明を抑制した変更なら人が戻してから再開する。誤検出で人が実装・レビュー記録の破棄を選んだ場合だけ新しく始める。",
    ),
    detail: `After the last review round, the change made what can silence a proof: ${found.join("; ")}.`,
  };
};

const RERUN_KINDS: readonly unknown[] = ["test", "ast-grep"];

export const rerunByProof = (
  earlier: Record<string, unknown>[],
  issueChanged: boolean,
): Record<string, unknown>[] =>
  earlier.filter(
    (entry) =>
      RERUN_KINDS.includes(objectOf(entry.proof)?.kind) &&
      objectOf(entry.current)?.verdict === "fails" &&
      !(issueChanged && typeof entry.quote === "string" && entry.quote !== ""),
  );

const matchesOf = (judgment: unknown): Match[] => {
  const matches = objectOf(judgment)?.matches;
  return Array.isArray(matches) ? (matches as Match[]) : [];
};

const baseMatchesOf = (base: unknown): Match[] =>
  objectOf(base)?.verdict === "fails" ? matchesOf(base) : [];

const PASSES_NOW =
  "The proof that made the finding required now passes on the current tree.";
const INTRODUCED_GONE =
  "The matches of the proof that the base commit did not have are gone from the current tree.";
const TEST_FAILS_NOW =
  "The test proof that made the finding required still fails on the current tree.";

const remainingSentence = (remaining: Match[]): string =>
  `The ast-grep proof that made the finding required still has ${remaining.length} match${remaining.length === 1 ? "" : "es"} on the current tree: ${remaining.map(({ file, text }) => `${file}: ${text}`).join("; ")}.`;

const IN_SCOPE_GONE =
  "The matches of the proof on the changed lines and in the functions that contain them are gone from the current tree.";

const inScopeSentence = (remaining: Match[]): string =>
  `The ast-grep proof that made the finding required still has ${remaining.length} match${remaining.length === 1 ? "" : "es"} on the changed lines or in the functions that contain them, or that the base commit did not have, on the current tree: ${remaining.map(({ file, line, text }) => `${file}:${line}: ${JSON.stringify(text)}`).join("; ")}.`;

const isScoped = (entry: Record<string, unknown>): boolean =>
  entry.basis === "in-scope" && Array.isArray(entry.in_scope);

export const recheckOf = async (
  entry: Record<string, unknown>,
  now: Judgment,
  scope: () => Promise<Found>,
): Promise<Recheck> => {
  if (
    now.verdict === "fails" &&
    objectOf(entry.proof)?.kind !== "test" &&
    isScoped(entry)
  ) {
    const found = await scope();
    return rechecked(
      entry,
      now,
      "failed" in found ? found : splitByScope(found.scope, now.matches ?? []),
    );
  }
  return rechecked(entry, now);
};

type Split = Pick<Recheck, "in_scope" | "out_of_scope">;

function rechecked(
  entry: Record<string, unknown>,
  now: Judgment,
  split?: Split | { failed: string },
): Recheck {
  const key = String(entry.key);
  if (now.verdict === "unrunnable")
    return { key, state: "unrunnable", current: now, reason: now.reason };
  if (now.verdict === "passes")
    return {
      key,
      state: "fixed",
      current: now,
      reason: PASSES_NOW,
      ...(isScoped(entry) ? { out_of_scope: [] } : {}),
    };
  if (objectOf(entry.proof)?.kind === "test")
    return { key, state: "open", current: now, reason: TEST_FAILS_NOW };
  const base = baseMatchesOf(entry.base);
  const matches = now.matches ?? [];
  if (isScoped(entry)) {
    if (!split || "failed" in split || !split.in_scope || !split.out_of_scope) {
      return {
        key,
        state: "unrunnable",
        current: now,
        reason: `launch.ts could not find the changed lines and the functions that contain them: ${split && "failed" in split ? split.failed : "missing scope"}`,
      };
    }
    const required = new Set(
      [...split.in_scope, ...introducedMatches(base, matches)].map((m) =>
        JSON.stringify(m),
      ),
    );
    const remaining = matches.filter((match) =>
      required.has(JSON.stringify(match)),
    );
    if (remaining.length === 0)
      return {
        key,
        state: "fixed",
        current: now,
        reason: IN_SCOPE_GONE,
        ...split,
      };
    return {
      key,
      state: "open",
      current: now,
      reason: inScopeSentence(remaining),
      ...split,
    };
  }
  const madeRequired =
    introducedMatches(base, matchesOf(entry.current)).length > 0;
  const remaining = madeRequired ? introducedMatches(base, matches) : matches;
  if (remaining.length === 0)
    return { key, state: "fixed", current: now, reason: INTRODUCED_GONE };
  return {
    key,
    state: "open",
    current: now,
    reason: remainingSentence(remaining),
  };
}

export function validMeasurement(kind: unknown, current: Judgment | null) {
  if (kind === "none") return current === null;
  if (
    (kind !== "test" && kind !== "ast-grep") ||
    !current ||
    typeof current.output !== "string"
  )
    return false;
  if (current.verdict === "unrunnable") return nonEmpty(current.reason);
  if (current.verdict !== "passes" && current.verdict !== "fails") return false;
  if (kind === "test")
    return (
      current.matches === undefined &&
      (current.failures === undefined ||
        (Array.isArray(current.failures) &&
          (current.verdict !== "passes" || current.failures.length === 0)))
    );
  const matches = current.matches;
  if (
    !Array.isArray(matches) ||
    (current.verdict === "passes") !== (matches.length === 0)
  )
    return false;
  return matches.every(
    (match) =>
      nonEmpty(match?.file) &&
      typeof match.text === "string" &&
      Number.isSafeInteger(match.line) &&
      match.line > 0 &&
      Number.isSafeInteger(match.end_line) &&
      match.end_line >= match.line,
  );
}

export function consistentRecheck(
  entry: Record<string, unknown>,
  check: Recheck,
) {
  const { in_scope, out_of_scope, current } = check;
  if (!current || !validMeasurement(objectOf(entry.proof)?.kind, current))
    return false;
  if (
    current.verdict === "fails" &&
    isScoped(entry) &&
    (in_scope || out_of_scope)
  ) {
    if (!Array.isArray(in_scope) || !Array.isArray(out_of_scope)) return false;
    const sorted = (matches: Match[]) =>
      JSON.stringify(matches.map((match) => JSON.stringify(match)).sort());
    if (
      sorted([...in_scope, ...out_of_scope]) !== sorted(current.matches ?? [])
    )
      return false;
  }
  return (
    rechecked(entry, current, { in_scope, out_of_scope }).state === check.state
  );
}

export const recheckAll = (
  measure: ReviewProof,
  tree: string,
  entries: Record<string, unknown>[],
  scope: () => Promise<Found>,
): Promise<Recheck[]> =>
  Promise.all(
    entries.map(async (entry) => {
      const now = await measure(tree, proofOf(entry.proof as ProofField));
      return recheckOf(entry, now, scope);
    }),
  );
