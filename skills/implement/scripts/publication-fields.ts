/// <reference types="node" />
import { git } from "../../_lib/gate_record.ts";
import { ASSESSED, nonEmpty, objectOf } from "./launch-state.ts";
import { ROLES } from "./prompts.ts";

export const quoted = (values: readonly unknown[]): string =>
  values.map((value) => `\`${String(value)}\``).join(", ");

export const repeatedIn = (values: readonly unknown[]) => {
  const seen = new Set<unknown>();
  const repeated = new Set<unknown>();
  for (const value of values) (seen.has(value) ? repeated : seen).add(value);
  return [...repeated];
};

const assessmentsUnaccepted = (value: unknown): string | null => {
  const assessments = objectOf(value);
  if (assessments === null)
    return `\`assessments\` must be an object with a non-blank string in ${quoted(ASSESSED)}.`;
  const blank = ASSESSED.filter((name) => !nonEmpty(assessments[name]));
  return blank.length === 0
    ? null
    : `\`assessments\` must have a non-blank string in ${quoted(blank)}.`;
};

function regularFilesIn(root: string, tree: string, paths: string[]) {
  const files = new Set<string>();
  const candidates = paths.filter(
    (path) =>
      !path.includes("\0") &&
      path.split("/").every((part) => part && part !== "." && part !== ".."),
  );
  if (!candidates.length) return files;
  const listed = git(
    ["--literal-pathspecs", "ls-tree", "-z", tree, "--", ...candidates],
    root,
  );
  if (!listed?.endsWith("\0")) return files;
  for (const entry of listed.split("\0")) {
    if (/^100(?:644|755) blob [0-9a-f]+\t/.test(entry))
      files.add(entry.slice(entry.indexOf("\t") + 1));
  }
  return files;
}

const DOCUMENTS_UNSHAPED =
  "`documents` must be an array whose every element is an object with a string `path`, a `role` of current, historical, or proposal, and a non-blank `reason`.";

const documentsUnaccepted = (
  value: unknown,
  root: string,
  tree: string,
): string | null => {
  if (!Array.isArray(value)) return DOCUMENTS_UNSHAPED;
  const documents = value.map(objectOf);
  const shaped = documents.every(
    (document) =>
      typeof document?.path === "string" &&
      ROLES.includes(document.role) &&
      nonEmpty(document.reason),
  );
  if (!shaped) return DOCUMENTS_UNSHAPED;
  const paths = documents.map((document) => document?.path as string);
  const unique = [...new Set(paths)];
  const files = regularFilesIn(root, tree, unique);
  const outside = unique.filter((path) => !files.has(path));
  if (outside.length > 0) {
    return `\`documents\` lists ${quoted(outside)}, which is not a regular file of this repository in this worktree as \`git ls-files\` prints it; name such a file in \`assessments.documentation\` instead.`;
  }
  const repeated = repeatedIn(paths);
  return repeated.length === 0
    ? null
    : `\`documents\` lists ${quoted(repeated)} more than once; list each path once.`;
};

const handoffUnaccepted = (value: unknown): string | null =>
  Array.isArray(value) && value.every(nonEmpty)
    ? null
    : "`handoff` must be an array of non-blank strings.";

export const publishedUnaccepted = (
  { assessments, documents, handoff }: Record<string, unknown>,
  root: string,
  tree: string,
): string | null =>
  assessmentsUnaccepted(assessments) ??
  documentsUnaccepted(documents, root, tree) ??
  handoffUnaccepted(handoff);
