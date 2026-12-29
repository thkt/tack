import { homedir } from "node:os";
import { dirname } from "node:path";
import { git } from "../../../_lib/gate.ts";
import {
  agreementKey,
  confirmation,
  type Prepared,
  isDigest,
  lastOf,
  writeLaunch,
} from "../launch/state.ts";
import { nonEmpty, objectOf, parseObject } from "../../../_lib/repository.ts";
import {
  type Problem,
  type Result,
  resumeWith,
  stopped,
} from "../launch/recovery.ts";
import { type BuiltBody, type ExpectedBody, mediaSection } from "./media.ts";
import { markdown } from "bun";
import { passedCheckText, passedCheckFor } from "../check.ts";
import { mediaPath } from "../capture/capture.ts";
import { type ReviewedChange } from "./pulls.ts";

const HOME_OR_DRIVE = /(?<![\w/:])(?:file:\/\/\/|~\/|[A-Za-z]:\\)/;

const rootPattern = (root: string, before = "") =>
  new RegExp(String.raw`${before}${RegExp.escape(root)}(?![\w.-])`);

const localPathsOf = (roots: string[]) => {
  const home = homedir().replace(/\/+$/, "");
  const patterns = [
    ...roots.map((root) => rootPattern(root)),
    ...(home === "" ? [] : [rootPattern(home, /(?<![\w/])/.source)]),
  ];
  return (value: string) =>
    HOME_OR_DRIVE.test(value) ||
    patterns.some((pattern) => pattern.test(value));
};

export function hasReference(text: string) {
  const separate = (content: string) => " " + content + " ";
  const plain = markdown.render(text, {
    code: () => " ",
    codespan: () => "`",
    listItem: separate,
    paragraph: separate,
    heading: separate,
    link: separate,
  });
  return /#\d|(?<![a-z0-9])(?:gh-\d|@[a-z0-9-])/i.test(
    plain.replace(/(^|\s)https?:\/\/[^\s<]+/gi, " "),
  );
}

const repoRootOf = (worktree: string): string[] => {
  const common = git(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    worktree,
  );
  return common === null ? [] : [dirname(common)];
};

const MEDIA_PATH = /^[\w@./-]+$/;

const publicationInput = (facts: ReviewedChange) => {
  const { stored, launch } = facts.prepared;
  const { review, shot } = facts;
  const media = shot?.files.map((file) => mediaPath(file.name)) ?? [];
  const unsupported = media.find((path) => !MEDIA_PATH.test(path));
  if (unsupported !== undefined) {
    const detail = `The media path ${JSON.stringify(unsupported)} has a character that launch.ts does not write into a pull request body.`;
    return { reason: "media-path-unsupported", detail };
  }
  const passed = passedCheckFor(
    lastOf(stored, "checks"),
    facts.tree,
    launch.required_scripts,
  );
  const evidence = {
    tree: facts.tree,
    check: passed ? passedCheckText(launch.required_scripts) : "unconfirmed",
    self: objectOf(review.self)?.verified,
    independent: objectOf(review.independent)?.verified,
  };
  const key = confirmation(
    launch.repository,
    launch.issue,
    launch.branch,
    launch.base_branch,
    facts.head,
    launch.base,
    agreementKey(facts.prepared),
    evidence,
    shot?.files,
    shot?.n,
  );
  return { key, evidence, media };
};

type PublicationInput = Exclude<
  ReturnType<typeof publicationInput>,
  { reason: string }
>;

const missingBody = (
  worktree: string,
  detail = "No validated publication for the accepted change.",
): Problem => ({
  reason: "publication-body-required",
  next: resumeWith(worktree, "body-retry"),
  detail,
});

function compose(
  facts: ReviewedChange,
  { evidence, media }: PublicationInput,
  input: string,
): string | Problem {
  const {
    launch: { issue },
    gate: { root },
  } = facts.prepared;
  const body = parseObject(input)?.body;
  if (!nonEmpty(body))
    return missingBody(root, "Expected a non-empty Markdown body.");
  const text = body.trim();
  if (
    text.includes("\0") ||
    localPathsOf([root, ...repoRootOf(root)])(text) ||
    hasReference(text)
  )
    return missingBody(
      root,
      "Remove local paths and NUL characters. Use code spans for mentions and Issue references. Check Markdown delimiters.",
    );
  const sections = [`Closes #${issue}`, text, `Reviewed commit: ${facts.head}`];
  if (evidence.check !== "unconfirmed") sections.push(evidence.check);
  sections.push(...mediaSection(media));
  return sections.join("\n\n").replaceAll("\\u0000", "\\^@") + "\n";
}

function targetId({ prepared: { gate, stored } }: ReviewedChange, key: string) {
  return confirmation(gate.root, key, objectOf(stored.publication));
}

export function deliveryBody(
  facts: ReviewedChange,
  submission: { id: string; input: string },
): BuiltBody | Problem {
  const input = publicationInput(facts);
  if (input.reason !== undefined) return input;
  if (submission.id !== targetId(facts, input.key))
    return {
      reason: "confirmation-mismatch",
      detail: "The confirmed version no longer matches.",
    };
  const text = compose(facts, input, submission.input);
  if (typeof text !== "string") return text;
  return {
    text,
    key: input.key,
    media: input.media,
    digest: confirmation(input.key, text),
  };
}

export function expectedDelivery(
  facts: ReviewedChange,
): ExpectedBody | Problem {
  const input = publicationInput(facts);
  if (input.reason !== undefined) return input;
  const { stored, gate } = facts.prepared;
  const digest = stored.publication_digest;
  return isDigest(digest)
    ? { key: input.key, media: input.media, digest }
    : missingBody(gate.root);
}

export function rememberDelivery(
  { stored, launchPath }: Prepared,
  { digest }: BuiltBody,
) {
  stored.publication_digest = digest;
  writeLaunch(launchPath, stored);
}

export function body(facts: ReviewedChange | Problem): Result {
  if ("reason" in facts) return stopped("body", facts);
  const input = publicationInput(facts);
  if (input.reason !== undefined) return stopped("body", input);
  const { launchPath, launch, gate } = facts.prepared;
  return {
    action: "body",
    ok: true,
    issue: launch.issue,
    repository: launch.repository,
    branch: launch.branch,
    commit: facts.head,
    tree: facts.tree,
    media: input.media,
    launch_file: launchPath,
    evidence: input.evidence,
    agreement: facts.agreement,
    next: resumeWith(
      gate.root,
      "publication-body",
      "--publish",
      targetId(facts, input.key),
    ),
  };
}
