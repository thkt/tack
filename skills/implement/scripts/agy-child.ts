import {
  type ChildOutcome,
  type ChildRun,
  runOnce,
  eventsOf,
  firstSession,
  readOnly,
} from "./child.ts";
import { addUsage, NO_USAGE } from "./usage.ts";
import { nonEmpty, objectOf, parseObject } from "./launch-state.ts";

const BASE_ARGS = [
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--sandbox",
  "--disable-slash-commands",
];
const DENIED = ["read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"];

const REVIEW_SETTINGS = settingsOf(true);
const IMPLEMENTATION_SETTINGS = settingsOf(false);

function settingsOf(reviewing: boolean) {
  return JSON.stringify({
    enableTerminalSandbox: true,
    toolPermission: "proceed-in-sandbox",
    allowNonWorkspaceAccess: false,
    agentMode: reviewing ? "" : "accept-edits",
    permissions: {
      allow: ["read_file(*)"],
      deny: reviewing ? ["write_file(*)", ...DENIED] : DENIED,
    },
  });
}

const conversationIdOf = (event: Record<string, unknown>): string | null =>
  event.event === "init" && nonEmpty(event.conversation_id)
    ? event.conversation_id
    : null;

export const agyArgv = (run: ChildRun): string[] => {
  const { evidenceDir, resume, model, effort, schema } = run;
  const argv = [...BASE_ARGS];
  if (evidenceDir) argv.push("--add-dir", evidenceDir);
  if (resume) argv.push("--conversation", resume);
  if (model !== undefined) argv.push("--model", model);
  if (effort !== undefined) argv.push("--effort", effort);
  if (schema !== undefined) argv.push("--json-schema", JSON.stringify(schema));
  argv.push(
    "--settings",
    readOnly(run) ? REVIEW_SETTINGS : IMPLEMENTATION_SETTINGS,
  );
  return argv;
};

export function runAgyOnce(run: ChildRun): Promise<ChildOutcome> {
  const input = { event: "user", message: { content: run.prompt } };
  return runOnce(
    "agy",
    agyArgv(run),
    { ...run, prompt: JSON.stringify(input) + "\n" },
    { idOf: conversationIdOf, noun: "conversation id" },
  );
}

export function agyTurnOf(
  outcome: ChildOutcome,
  { resume, schema }: Pick<ChildRun, "resume" | "schema">,
) {
  const events = eventsOf(outcome.stdout);
  const event = objectOf(events.findLast((e) => e.event === "result")?.result);
  const parsed = replyOf(events, event, schema !== undefined);
  return {
    event,
    parsed,
    sessionLost: conversationLost(outcome, resume, event),
    completedWithoutSession:
      typeof parsed === "string" &&
      event?.status === "SUCCESS" &&
      nonEmpty(event.response),
  };
}

const conversationLost = (
  { timedOut, sessionError, code, stderr }: ChildOutcome,
  expectedId: string | undefined,
  result: Record<string, unknown> | null,
): boolean => {
  if (expectedId === undefined || timedOut || sessionError !== undefined)
    return false;
  const { status, error } = result ?? {};
  const failed = code !== 0 || status !== "SUCCESS";
  const missing = `conversation "${expectedId}" not found`;
  return (
    failed &&
    (stderr.includes(missing) ||
      (typeof error === "string" && error.includes(missing)))
  );
};

const errorOf = (error: unknown): string =>
  error === undefined
    ? ""
    : `: ${typeof error === "string" ? error : JSON.stringify(error)}`;

const schemaOutputOf = (result: Record<string, unknown>) =>
  objectOf(result.json_schema) && objectOf(result.structured_output);

const replyOf = (
  events: Record<string, unknown>[],
  result: Record<string, unknown> | null,
  expectSchema: boolean,
): Record<string, unknown> | string => {
  if (result === null)
    return "agy printed no result event whose result is an object.";
  if (result.status !== "SUCCESS")
    return `agy ended with the status ${String(result.status)}${errorOf(result.error)}.`;

  const sessionId = nonEmpty(result.conversation_id)
    ? result.conversation_id
    : firstSession(events, conversationIdOf);
  if (sessionId === undefined)
    return "agy printed no conversation_id in its init or result event.";

  const response = typeof result.response === "string" ? result.response : "";
  const usage = objectOf(result.usage) ?? {};
  return {
    session_id: sessionId,
    result: response,
    structured_output: expectSchema
      ? (schemaOutputOf(result) ?? parseObject(response))
      : null,
    usage: addUsage(NO_USAGE, {
      input_tokens: usage.input_tokens,
      cached_input_tokens: usage.cache_read_tokens,
      output_tokens: usage.output_tokens,
    }),
  };
};

export const agyChild = {
  once: runAgyOnce,
  decode: agyTurnOf,
  command: "agy",
  newSession: undefined,
};
