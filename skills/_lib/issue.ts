export const TYPE_BY_PREFIX: Record<string, string> = { bug: "fix", feature: "feat", docs: "docs", chore: "chore" };

export function issueDraftOf(title: string, body: unknown): { type: string } | { reason: string; detail: string } {
  const prefix = (/^\[(\w+)\]/.exec(title)?.[1] ?? "").toLowerCase();
  if (!Object.hasOwn(TYPE_BY_PREFIX, prefix)) {
    const accepted = Object.keys(TYPE_BY_PREFIX).map((key) => `[${key[0].toUpperCase()}${key.slice(1)}]`);
    return { reason: "issue-untyped", detail: `Start the Issue title with one of ${accepted.join(", ")}.` };
  }
  if (typeof body !== "string") return { reason: "issue-unreadable", detail: "Missing Issue body." };
  if (!body.trim()) return { reason: "issue-empty", detail: "The Issue body is empty." };
  return { type: TYPE_BY_PREFIX[prefix] };
}
