import {
  type ChildOutcome,
  type ChildRun,
  runOnce,
  lostSession,
  eventsOf,
  firstSession,
  readOnly,
} from "./session.ts";
import { addUsage, NO_USAGE } from "../usage.ts";
import { nonEmpty, objectOf, parseObject } from "../../../_lib/repository.ts";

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
  const { evidenceDirs = [], resume, model, effort, schema } = run;
  const argv = [
    ...BASE_ARGS,
    ...evidenceDirs.flatMap((dir) => ["--add-dir", dir]),
  ];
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

function runAgyOnce(run: ChildRun): Promise<ChildOutcome> {
  const input = { event: "user", message: { content: run.prompt } };
  return runOnce(
    "agy",
    agyArgv(run),
    { ...run, prompt: JSON.stringify(input) + "\n" },
    { idOf: conversationIdOf, noun: "conversation id" },
  );
}

function agyTurnOf(outcome: ChildOutcome, { resume, schema }: ChildRun) {
  const events = eventsOf(outcome);
  const event = objectOf(events.findLast((e) => e.event === "result")?.result);
  const initial = firstSession(events, conversationIdOf);
  const success = event?.status === "SUCCESS";
  const session = nonEmpty(event?.conversation_id)
    ? event.conversation_id
    : initial;
  const sessionLost = lostSession(
    outcome,
    resume,
    `conversation "${resume}" not found`,
    success ? null : event,
  );
  const turn = (
    parsed: string | Record<string, unknown>,
    completedWithoutSession = false,
  ) => ({ event, sessionLost, parsed, completedWithoutSession });
  if (!event)
    return turn("agy printed no result event whose result is an object.");
  if (!success)
    return turn(
      `agy ended with the status ${String(event.status)}${errorOf(event.error)}.`,
    );
  if (!session)
    return turn(
      "agy printed no conversation_id in its init or result event.",
      nonEmpty(event.response),
    );
  if (initial && session !== initial)
    return turn("agy changed conversation_id between init and result.");
  return turn(replyOf(session, event, schema !== undefined));
}

const errorOf = (error: unknown): string =>
  error === undefined
    ? ""
    : `: ${typeof error === "string" ? error : JSON.stringify(error)}`;

const schemaOutputOf = (result: Record<string, unknown>) =>
  objectOf(result.json_schema) && objectOf(result.structured_output);

const replyOf = (
  sessionId: string,
  result: Record<string, unknown>,
  expectSchema: boolean,
) => {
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
