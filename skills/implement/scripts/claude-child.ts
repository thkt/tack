import { randomUUID } from "node:crypto";
import {
  type ChildRun,
  type ChildOutcome,
  runOnce,
  eventsOf,
} from "./child.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  errorMessage,
  objectOf,
  parseObject,
  nonEmpty,
} from "./launch-state.ts";

const CHILD_TOOLS =
  process.env.CLAUDE_RUN_TOOLS || "Read,Write,Edit,MultiEdit,Glob,Grep,LS";
export const GIVE_REPLY =
  "Your work in this session is done. Give its result now through the structured output, in the shape the schema asks for. Do no further work.";

const GITHUB_HOSTS = ["github.com", "api.github.com", "*.github.com"];

const givenSettingsOf = (cwd: string): Record<string, unknown> | string => {
  const given = process.env.CLAUDE_RUN_SETTINGS;
  if (!given) return {};
  if (/^\s*[{[]/.test(given)) {
    return (
      parseObject(given) ?? `CLAUDE_RUN_SETTINGS is not a JSON object: ${given}`
    );
  }
  const path = resolve(cwd, given);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    return `CLAUDE_RUN_SETTINGS names a file that could not be read: ${errorMessage(err)}`;
  }
  return (
    parseObject(text) ??
    `CLAUDE_RUN_SETTINGS names ${path}, which does not hold a JSON object.`
  );
};

function deniedDomainsOf(value: unknown): string[] {
  const hosts = Array.isArray(value)
    ? value.filter((host) => typeof host === "string")
    : [];
  return [...new Set([...hosts, ...GITHUB_HOSTS])];
}

const sandboxedSettingsOf = (
  given: Record<string, unknown>,
): Record<string, unknown> => {
  const sandbox = objectOf(given.sandbox) ?? {};
  const network = objectOf(sandbox.network) ?? {};
  return {
    ...given,
    sandbox: {
      ...sandbox,
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      network: {
        ...network,
        strictAllowlist: true,
        deniedDomains: deniedDomainsOf(network.deniedDomains),
      },
    },
  };
};

export const claudeArgv = (
  run: ChildRun,
  given: Record<string, unknown>,
): string[] => {
  const { model, tools, effort, evidenceDir, resume, sessionId, schema } = run;
  const argv = [
    "-p",
    "--model",
    model ?? "opus",
    "--output-format",
    ...(run.everyTurn ? ["stream-json", "--verbose"] : ["json"]),
    "--allowedTools",
    tools ?? CHILD_TOOLS,
    "--disallowedTools",
    "Agent,Workflow",
  ];
  if (evidenceDir) argv.push("--add-dir", evidenceDir);
  if (effort) argv.push("--effort", effort);
  if (resume) {
    argv.push("--resume", resume);
    if (run.fork) argv.push("--fork-session");
  }
  if (sessionId) argv.push("--session-id", sessionId);
  if (schema) argv.push("--json-schema", JSON.stringify(schema));
  argv.push("--settings", JSON.stringify(sandboxedSettingsOf(given)));
  return argv;
};

export const runClaudeOnce = (run: ChildRun): Promise<ChildOutcome> => {
  const given = givenSettingsOf(run.cwd);
  if (typeof given === "string") {
    return Promise.resolve({
      code: 1,
      launchFailed: true,
      stdout: "",
      stderr: `claude was not started: ${given}`,
      timedOut: false,
      durationMs: 0,
    });
  }
  return runOnce("claude", claudeArgv(run, given), run);
};

const claudeReplyOf = (
  outcome: ChildOutcome,
  everyTurn = false,
): Record<string, unknown> | string => {
  if (!everyTurn)
    return parseObject(outcome.stdout) ?? `claude -p printed no JSON object.`;
  const turns = eventsOf(outcome.stdout).filter(
    (event) => event.type === "result",
  );
  if (turns.length === 0) return `claude -p printed no result event.`;
  const said = turns.map((turn) => turn.result).filter(nonEmpty);
  return {
    ...turns.at(-1),
    result: said.map((text) => text.trim()).join("\n\n"),
  };
};

export function claudeTurnOf(outcome: ChildOutcome, run: ChildRun) {
  const parsed = claudeReplyOf(outcome, run.everyTurn);
  const data = typeof parsed === "string" ? {} : parsed;
  const usage = objectOf(data.usage);
  return {
    parsed,
    sessionLost:
      outcome.code !== 0 &&
      outcome.stderr.includes("No conversation found with session ID"),
    completedWithoutSession:
      typeof data.session_id !== "string" && nonEmpty(data.result),
    charge: {
      session_id: data.session_id,
      duration_ms:
        typeof data.duration_ms === "number"
          ? data.duration_ms
          : outcome.durationMs,
      input_tokens: usage?.input_tokens,
      cached_input_tokens: usage?.cache_read_input_tokens,
      output_tokens: usage?.output_tokens,
      cost_usd: data.total_cost_usd,
    },
  };
}

export const claudeChild = {
  once: runClaudeOnce,
  decode: claudeTurnOf,
  command: "claude -p",
  newSession: randomUUID,
};
