/// <reference types="node" />
import { type ChildOutcome, type ChildRun, runOnce } from "./claude-child.ts";
import { addUsage, eventsOf, NO_USAGE, sessionWatcher } from "./codex-child.ts";
import { nonEmpty, objectOf, parseObject } from "./launch-state.ts";

const IN_SANDBOX = `proceed-in-sandbox`;
const ACCEPT_EDITS = `accept-edits`;
const DENIED = ["read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"];

const settingsOf = (reviewing: boolean): Record<string, unknown> => ({
  enableTerminalSandbox: true,
  toolPermission: IN_SANDBOX,
  allowNonWorkspaceAccess: false,
  agentMode: reviewing ? "" : ACCEPT_EDITS,
  permissions: { allow: ["read_file(*)"], deny: reviewing ? ["write_file(*)", ...DENIED] : DENIED },
});

export const agyArgv = (run: ChildRun): string[] => [
  "--input-format", "stream-json", "--output-format", "stream-json", "--sandbox", "--disable-slash-commands",
  ...(run.resume ? ["--conversation", run.resume] : []),
  ...(run.model === undefined ? [] : ["--model", run.model]),
  ...(run.effort === undefined ? [] : ["--effort", run.effort]),
  ...(run.schema === undefined ? [] : ["--json-schema", JSON.stringify(run.schema)]),
  "--settings", JSON.stringify(settingsOf(run.schema !== undefined)),
];

export const agyInputOf = (prompt: string): string => `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`;

const conversationIdOf = (event: Record<string, unknown>): string | null =>
  event.event === "init" && nonEmpty(event.conversation_id) ? event.conversation_id : null;

const agyResultOf = (stdout: string): Record<string, unknown> | null =>
  objectOf(eventsOf(stdout).filter((event) => event.event === "result").at(-1)?.result);

export const agyConversationLost = (outcome: ChildOutcome, expectedId: string): boolean => {
  if (outcome.timedOut || outcome.sessionError !== undefined) return false;
  const last = agyResultOf(outcome.stdout);
  if (outcome.code === 0 && last?.status === "SUCCESS") return false;
  const missing = `conversation "${expectedId}" not found`;
  return outcome.stderr.includes(missing) || (typeof last?.error === "string" && last.error.includes(missing));
};

const errorOf = (error: unknown): string => (error === undefined ? "" : `: ${typeof error === "string" ? error : JSON.stringify(error)}`);

export const agyReplyOf = (stdout: string, expectSchema: boolean): Record<string, unknown> | string => {
  const result = agyResultOf(stdout);
  if (result === null) return "agy printed no result event whose result is an object.";
  if (result.status !== "SUCCESS") return `agy ended with the status ${String(result.status)}${errorOf(result.error)}.`;
  const sessionId = nonEmpty(result.conversation_id) ? result.conversation_id : eventsOf(stdout).map(conversationIdOf).find((id) => id !== null);
  if (sessionId === undefined || sessionId === null) return "agy printed no conversation_id in its init or result event.";
  const response = typeof result.response === "string" ? result.response : "";
  const structured = !expectSchema
    ? null
    : objectOf(result.json_schema) !== null
      ? (objectOf(result.structured_output) ?? parseObject(response))
      : parseObject(response);
  const raw = objectOf(result.usage) ?? {};
  const usage = addUsage(NO_USAGE, { input_tokens: raw.input_tokens, cached_input_tokens: raw.cache_read_tokens, output_tokens: raw.output_tokens });
  return { session_id: sessionId, result: response, structured_output: structured, usage };
};

export const runAgyOnce = async (run: ChildRun): Promise<ChildOutcome> => {
  let pid = 0;
  const watch = sessionWatcher(run.onSession, () => pid, conversationIdOf, "conversation id");
  const started = (child: number) => {
    pid = child;
    run.onStart?.(child);
  };
  const outcome = await runOnce("agy", agyArgv(run), { ...run, prompt: agyInputOf(run.prompt), onStart: started }, watch.onStdout);
  const sessionError = watch.error();
  return sessionError === undefined ? outcome : { ...outcome, sessionError };
};
