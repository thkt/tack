import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../../../_lib/gate.ts";
import type { ReviewCapture } from "../capture/capture.ts";
import {
  type ChildRun,
  type ChildOutcome,
  readOnly,
  runOnce,
  lostSession,
} from "./session.ts";
import { objectOf, parseObject, nonEmpty } from "../../../_lib/repository.ts";

const READ_TOOLS = "Read,Glob,Grep";
const EDIT_TOOLS = READ_TOOLS + ",Write,Edit";
const GITHUB_HOSTS = ["github.com", "api.github.com", "*.github.com"];

function deniedDomainsOf(value: unknown): string[] {
  const hosts = Array.isArray(value)
    ? value.filter((host) => typeof host === "string")
    : [];
  return [...new Set([...hosts, ...GITHUB_HOSTS])];
}

function sandboxedSettingsOf(given: Record<string, unknown>) {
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
}

export const claudeArgv = (
  run: ChildRun,
  given: Record<string, unknown>,
): string[] => {
  const { model, effort, evidenceDirs, resume, sessionId, schema } = run;
  const reviewing = readOnly(run);
  const argv = [
    "-p",
    "--model",
    model ?? "opus",
    "--output-format",
    "json",
    "--permission-prompts",
    "none",
    "--tools",
    reviewing ? READ_TOOLS : EDIT_TOOLS + ",Bash",
    "--disallowedTools",
    "mcp__*",
    "--strict-mcp-config",
  ];
  if (reviewing) argv.push("--restricted");
  else argv.push("--allowedTools", process.env.CLAUDE_RUN_TOOLS || EDIT_TOOLS);
  if (evidenceDirs?.length) argv.push("--add-dir", ...evidenceDirs);
  if (effort) argv.push("--effort", effort);
  if (resume) {
    if (reviewing) argv.push("--system-prompt-snapshot", "off");
    argv.push("--resume", resume);
    if (run.fork) argv.push("--fork-session");
  }
  if (sessionId) argv.push("--session-id", sessionId);
  if (schema) argv.push("--json-schema", JSON.stringify(schema));
  argv.push("--settings", JSON.stringify(sandboxedSettingsOf(given)));
  return argv;
};

async function runClaudeOnce(run: ChildRun): Promise<ChildOutcome> {
  const settings = process.env.CLAUDE_RUN_SETTINGS;
  const given = settings ? parseObject(settings) : {};
  if (!given) {
    return {
      code: 1,
      launchFailed: true,
      stdout: "",
      stderr:
        "claude was not started: CLAUDE_RUN_SETTINGS is not a JSON object.",
      timedOut: false,
      durationMs: 0,
    };
  }
  return runOnce("claude", claudeArgv(run, given), run);
}

function claudeReplyOf(data: Record<string, unknown> | null, run: ChildRun) {
  if (!data) return "claude -p printed no JSON object.";
  if (data.type !== undefined && data.type !== "result")
    return "claude -p did not return a result.";
  if (data.is_error === true)
    return nonEmpty(data.result) ? data.result : "claude -p reported an error.";
  if (!run.writeReport) return data;
  const { earlier_results, result } = data;
  const last = typeof result === "string" ? result.trim() : "";
  if (!Array.isArray(earlier_results) || parseObject(last))
    return { ...data, result: last };
  return {
    ...data,
    result: [...earlier_results, last]
      .filter(nonEmpty)
      .map((text) => text.trim())
      .join("\n\n"),
  };
}

function claudeTurnOf(outcome: ChildOutcome, run: ChildRun) {
  const data = parseObject(outcome.stdout);
  const parsed = claudeReplyOf(data, run);
  const usage = objectOf(data?.usage);
  return {
    parsed,
    sessionLost: lostSession(
      outcome,
      run.resume,
      `No conversation found with session ID: ${run.resume}`,
    ),
    completedWithoutSession:
      typeof parsed !== "string" &&
      !nonEmpty(parsed.session_id) &&
      nonEmpty(parsed.result),
    charge: {
      session_id: data?.session_id,
      duration_ms:
        typeof data?.duration_ms === "number"
          ? data.duration_ms
          : outcome.durationMs,
      input_tokens: usage?.input_tokens,
      cached_input_tokens: usage?.cache_read_input_tokens,
      output_tokens: usage?.output_tokens,
      cost_usd: data?.total_cost_usd,
    },
  };
}

function reviewFiles(
  root: string,
  base: string,
  tree: string,
  shot: ReviewCapture | null,
) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "launch-diff-"));
  const diff = join(dir.path, "changes.diff");

  const flags = [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--output=" + diff,
  ];
  if (git([...flags, base, tree, "--"], root) === null)
    return Object.assign(dir, { error: "Cannot prepare the review diff." });
  return Object.assign(dir, {
    diff,
    capture: shot,
    dirs: shot ? [dir.path, shot.output] : [dir.path],
  });
}

export const claudeChild = {
  reviewFiles,
  once: runClaudeOnce,
  decode: claudeTurnOf,
  command: "claude -p",
  newSession: () => crypto.randomUUID(),
};
