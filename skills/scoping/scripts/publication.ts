import { hash } from "node:crypto";
import { objectOf } from "../../_lib/repository.ts";
import {
  addsMissingPrefix,
  openDraftOf,
  handoffOf,
  type ViewedIssue,
} from "../../_lib/issue.ts";

export function checkUrl(repository: string, url: string) {
  const target =
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/[1-9]\d*$/.exec(url);
  if (target?.[1].toLowerCase() !== repository.toLowerCase())
    throw new Error(`Expected a github.com Issue URL for ${repository}.`);
}

export function validateIssue(
  repository: string,
  issue: unknown,
  expected?: string,
) {
  const value = objectOf(issue);
  if (
    !value ||
    typeof value.url !== "string" ||
    typeof value.title !== "string" ||
    typeof value.body !== "string" ||
    (value.state !== "OPEN" && value.state !== "CLOSED")
  )
    throw new Error("Invalid GitHub Issue.");
  checkUrl(repository, value.url);
  if (expected && value.url.toLowerCase() !== expected.toLowerCase())
    throw new Error(`GitHub returned a different Issue URL than ${expected}.`);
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
  const issue: ViewedIssue = validateIssue(repository, data, url);
  if (expectedState && issue.state !== expectedState)
    throw new Error(`State mismatch for ${url}.`);
  if (issue.title !== title) throw new Error(`Title mismatch for ${url}.`);
  if (issue.body !== body) throw new Error(`Body mismatch for ${url}.`);
  const result = { url: issue.url, state: issue.state };
  if (!expectedState || !Array.isArray(issue.comments)) return result;
  const handoff = readyHandoff(issue);
  return "detail" in handoff ? result : { ...result, handoff };
}

export function readyHandoff(issue: ViewedIssue) {
  const draft = openDraftOf(String(issue.url).split("/").at(-1)!, issue);
  if ("reason" in draft) return draft;
  const handoff = handoffOf(issue);
  if (handoff.missing_sections.length)
    return {
      detail: `Missing requirements in ${handoff.missing_sections.join(", ")}.`,
    };
  return { issue, ...draft, ...handoff };
}

export function publicationCommand(
  title: string,
  current: { title: string } | { terms: string },
  number: string,
) {
  if (!("title" in current)) return ["create", "--title", title];
  if (title === current.title) return ["edit", number];
  if (!addsMissingPrefix(current.title, title))
    throw new Error("Only add a missing prefix.");
  return ["edit", number, "--title", title];
}

export const reviewId = (review: unknown, title?: string, body?: string) =>
  hash("sha256", JSON.stringify([review, title, body]));
