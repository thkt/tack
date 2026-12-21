/// <reference types="node" />
import { type ChildOutcome, type ChildRun, runOnce } from "./claude-child.ts";
import { addUsage, eventsOf, NO_USAGE } from "./codex-child.ts";
import { nonEmpty, objectOf, parseObject } from "./launch-state.ts";

const IN_SANDBOX = `proceed-in-sandbox`;
const ACCEPT_EDITS = `accept-edits`;
const DENIED = ["read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"];

const settingsOf = (reviewing: boolean): Record<string, unknown> => ({
  enableTerminalSandbox: true,
  toolPermission: IN_SANDBOX,
  allowNonWorkspaceAccess: false,
  agentMode: reviewing ? "" : ACCEPT_EDITS,
  permissions: {
    allow: ["read_file(*)"],
    deny: reviewing ? ["write_file(*)", ...DENIED] : DENIED,
  },
});

export const agyArgv = (run: ChildRun): string[] => [
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--sandbox",
  "--disable-slash-commands",
  ...(run.evidenceDir ? ["--add-dir", run.evidenceDir] : []),
  ...(run.resume ? ["--conversation", run.resume] : []),
  ...(run.model === undefined ? [] : ["--model", run.model]),
  ...(run.effort === undefined ? [] : ["--effort", run.effort]),
  ...(run.schema === undefined
    ? []
    : ["--json-schema", JSON.stringify(run.schema)]),
  "--settings",
  JSON.stringify(settingsOf(run.schema !== undefined && !run.writeReport)),
];

const agyInputOf = (prompt: string): string =>
  `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`;

const conversationIdOf = (event: Record<string, unknown>): string | null =>
  event.event === "init" && nonEmpty(event.conversation_id)
    ? event.conversation_id
    : null;

const agyResultOf = (
  events: Record<string, unknown>[],
): Record<string, unknown> | null =>
  objectOf(events.findLast((event) => event.event === "result")?.result);

export const agyConversationLost = (
  outcome: ChildOutcome,
  expectedId: string,
): boolean => {
  if (outcome.timedOut || outcome.sessionError !== undefined) return false;
  const last = agyResultOf(eventsOf(outcome.stdout));
  if (outcome.code === 0 && last?.status === "SUCCESS") return false;
  const missing = `conversation "${expectedId}" not found`;
  return (
    outcome.stderr.includes(missing) ||
    (typeof last?.error === "string" && last.error.includes(missing))
  );
};

const errorOf = (error: unknown): string =>
  error === undefined
    ? ""
    : `: ${typeof error === "string" ? error : JSON.stringify(error)}`;

export const agyReplyOf = (
  stdout: string | Record<string, unknown>[],
  expectSchema: boolean,
): Record<string, unknown> | string => {
  const events = typeof stdout === "string" ? eventsOf(stdout) : stdout;
  const result = agyResultOf(events);
  if (result === null)
    return "agy printed no result event whose result is an object.";
  if (result.status !== "SUCCESS")
    return `agy ended with the status ${String(result.status)}${errorOf(result.error)}.`;
  const sessionId = nonEmpty(result.conversation_id)
    ? result.conversation_id
    : events
        .values()
        .map(conversationIdOf)
        .find((id) => id !== null);
  if (sessionId === undefined || sessionId === null)
    return "agy printed no conversation_id in its init or result event.";
  const response = typeof result.response === "string" ? result.response : "";
  const structured = !expectSchema
    ? null
    : objectOf(result.json_schema) !== null
      ? (objectOf(result.structured_output) ?? parseObject(response))
      : parseObject(response);
  const raw = objectOf(result.usage) ?? {};
  const usage = addUsage(NO_USAGE, {
    input_tokens: raw.input_tokens,
    cached_input_tokens: raw.cache_read_tokens,
    output_tokens: raw.output_tokens,
  });
  return {
    session_id: sessionId,
    result: response,
    structured_output: structured,
    usage,
  };
};

export const runAgyOnce = async (run: ChildRun): Promise<ChildOutcome> =>
  runOnce(
    "agy",
    agyArgv(run),
    { ...run, prompt: agyInputOf(run.prompt) },
    { idOf: conversationIdOf, noun: "conversation id" },
  );
