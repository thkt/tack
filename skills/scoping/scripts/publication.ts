import { hash } from "node:crypto";
import { objectOf } from "../../_lib/repository.ts";
import { addsMissingPrefix } from "../../_lib/issue.ts";

export function checkUrl(repository: string, url: string) {
  const target =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/[1-9]\d*$/.exec(url);
  if (target?.[1].toLowerCase() !== repository.toLowerCase())
    throw new Error(`invalid-issue-url ${repository}`);
}

export function validateIssue(
  repository: string,
  issue: unknown,
  expected?: string,
) {
  const value = objectOf(issue);
  if (
    typeof value?.url !== "string" ||
    typeof value.title !== "string" ||
    typeof value.body !== "string" ||
    (value.state !== "OPEN" && value.state !== "CLOSED")
  )
    throw new Error("invalid-issue");
  checkUrl(repository, value.url);
  if (expected && value.url.toLowerCase() !== expected.toLowerCase())
    throw new Error(`issue-url-mismatch ${expected}`);
  return {
    ...value,
    url: value.url,
    title: value.title,
    body: value.body,
    state: value.state,
  };
}

export function publicationResult(
  repository: string,
  data: unknown,
  url: string,
  title: string,
  body: string,
  expectedState?: string,
) {
  const issue = validateIssue(repository, data, url);
  if (expectedState && issue.state !== expectedState)
    throw new Error(`state-mismatch ${url}`);
  if (issue.title !== title) throw new Error(`title-mismatch ${url}`);
  if (issue.body !== body) throw new Error(`body-mismatch ${url}`);
  return { url: issue.url, state: issue.state };
}

export function publicationCommand(
  title: string,
  current: { title: string } | { terms: string },
  number: string,
) {
  if (!("title" in current)) return ["create", "--title", title];
  if (title === current.title) return ["edit", number];
  if (!addsMissingPrefix(current.title, title))
    throw new Error("issue-title-change-forbidden");
  return ["edit", number, "--title", title];
}

export const reviewId = (value: unknown) =>
  hash("sha256", JSON.stringify(value));

export function searchSummary(snapshot: {
  repository: string;
  terms: string;
  issues: ReturnType<typeof validateIssue>[];
}) {
  const terms = snapshot.terms
    .replaceAll('"', "")
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((term) => term.toLowerCase());
  const issues = snapshot.issues.map(({ url, state, title, body }) => {
    if (body.length <= 240) return { url, state, title, body };
    const text = body.toLowerCase();
    const match = terms
      .values()
      .map((term) => text.indexOf(term))
      .find((index) => index >= 0);
    const start = Math.max(0, (match ?? 0) - 90);
    return {
      url,
      state,
      title,
      excerpt: body.slice(start, start + 240),
      truncated: true,
    };
  });
  return { ...snapshot, issues };
}
