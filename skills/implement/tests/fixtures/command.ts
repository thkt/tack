import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import type { Fixture } from "./launcher.ts";

export function writeBunCommand(dir: string, name: string, script: string) {
  const path = join(dir, name);
  writeFileSync(path + ".js", script);
  if (!existsSync(path + ".bun")) symlinkSync(process.execPath, path + ".bun");
  if (!existsSync(path))
    symlinkSync(join(import.meta.dirname, "session.sh"), path);
}

export function bunCommand(f: Fixture, name: string, script: string): void {
  const dir = join(f.bin, "commands");
  mkdirSync(dir, { recursive: true });
  writeBunCommand(
    dir,
    name,
    `const fs = require("node:fs");
const logs = process.env.LOGS;
const args = process.argv.slice(2);
${script}`,
  );
}

const providerPrelude = (prompt: string, provider: string) => `
function waitForValue(read, limitMs, intervalMs = 20) {
  const until = Date.now() + limitMs;
  for (;;) {
    const value = read();
    if (value || Date.now() >= until) return value;
    Bun.sleepSync(intervalMs);
  }
}
if (["evaluation", "evaluation-retry"].includes(process.env.TACK_LAUNCH_ROLE)) {
  const { readEvaluation } = require(${JSON.stringify(join(import.meta.dirname, "../review/fixtures/evaluation.ts"))});
  const descriptor = JSON.parse(${prompt}.split("EVALUATION_INPUT\\n").at(-1).split("\\n")[0]);
  const input = readEvaluation(descriptor);
  const { scriptedVotes } = require(${JSON.stringify(join(import.meta.dirname, "../review/fixtures/panel.ts"))});
  const votes = scriptedVotes(input);
  const side = process.env.TACK_LAUNCH_SIDE;
  const usage = { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, total_tokens: 0 };
  const answers = logs + "/assessment.json";
  if (fs.existsSync(answers)) {
    if (fs.existsSync(logs + "/check-private")) {
      const checkpoint = fs.readFileSync(logs + "/check-private", "utf8");
      const files = fs.readdirSync(descriptor.dir).map(file => fs.readFileSync(descriptor.dir + "/" + file, "utf8"));
      if (fs.existsSync(checkpoint) || [${prompt}, ...files].some(text => text.includes("private rationale"))) process.exit(5);
    }
    const correcting = process.env.TACK_LAUNCH_ROLE === "evaluation-retry";
    if (correcting && fs.existsSync(logs + "/correct-once")) {
      const retry = JSON.parse(fs.readFileSync(logs + "/correct-once", "utf8") || "null");
      fs.appendFileSync(logs + "/corrections", side + " " + args[args.indexOf("--resume") + 1] + "\\n");
      if (retry === "failed") process.exit(3);
      if (retry) Object.assign(votes.at(-1), retry);
    }
    const plan = JSON.parse(fs.readFileSync(answers, "utf8"));
    Object.assign(usage, plan.usage?.[side]);
    const change = correcting && fs.existsSync(logs + "/correct-once") ? null : plan[input.phase]?.[side];
    if (change === "failed") process.exit(3);
    if (change === "missing-index") fs.unlinkSync(descriptor.dir + "/" + descriptor.index);
    else if (change === "missing") votes.pop();
    else if (change) Object.assign(votes[0], change);
    fs.writeFileSync(logs + "/" + input.phase + "-" + side, JSON.stringify(input));
  }
  const structured_output = { votes:votes.map(({quote,question,missing,...rest})=>({
    ...(rest.judgment === "human-decision" ? { question, missing } : rest.judgment === "invalid-proof" ? { missing } : {}),
    quote_id:quote===""?0:Number(Object.keys(input.lines).find(id=>input.lines[id]===quote)),
    ...rest
  })), read_error: "" };
  const emit = event => console.log(JSON.stringify(event));
  if ("${provider}" === "codex") {
    emit({ type: "thread.started", thread_id: "assessment" });
    emit({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(structured_output) } });
    emit({ type: "turn.completed", usage });
  } else if ("${provider}" === "agy") {
    emit({ event: "init", conversation_id: "assessment", model: "fake" });
    emit({ event: "result", result: { conversation_id: "assessment", status: "SUCCESS", response: JSON.stringify(structured_output), structured_output, usage } });
  } else emit({ session_id: "assessment", structured_output, total_cost_usd: 0 });
  process.exit(0);
}
`;

export const scriptedClaude = (f: Fixture, script: string) =>
  bunCommand(
    f,
    "claude",
    `const stdin = fs.readFileSync(0, "utf8");\n${providerPrelude("stdin", "claude")}${script}`,
  );

export function scriptedTurn(name: "run" | "agy" | "codex") {
  const file = name === "run" ? "script.json" : `${name}-plan.json`;
  return `
const log = logs + "/${name}-calls";
const prefix = role + " ";
const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\\n") : [];
const index = calls.filter(line => line.startsWith(prefix)).length;
const readTurn = () => JSON.parse(fs.readFileSync(logs + "/${file}", "utf8"))[role]?.[index] || {};
const recordCall = data => fs.appendFileSync(log, prefix + JSON.stringify(data) + "\\n");
`;
}

export const logLines = (f: Fixture, name: string): string[] => {
  const path = join(f.logs, name);
  return existsSync(path)
    ? readFileSync(path, "utf8").split("\n").filter(Boolean)
    : [];
};

export const USAGE = {
  input_tokens: 10,
  cached_input_tokens: 4,
  output_tokens: 2,
};

export type Usage = typeof USAGE;

export const sumOf = (usages: Usage[]): Usage =>
  usages.reduce(
    (sum, usage) => ({
      input_tokens: sum.input_tokens + usage.input_tokens,
      cached_input_tokens: sum.cached_input_tokens + usage.cached_input_tokens,
      output_tokens: sum.output_tokens + usage.output_tokens,
    }),
    { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 },
  );

export function fakeProvider(
  f: Fixture,
  provider: "agy" | "codex",
  plan: object,
  identify: string,
  respond: string,
): void {
  writeFileSync(join(f.logs, `${provider}-plan.json`), JSON.stringify(plan));
  bunCommand(
    f,
    provider,
    `${identify}
${providerPrelude(provider === "agy" ? "prompt" : "stdin", provider)}
${scriptedTurn(provider)}
const turn = readTurn();
let n = 1;
for (;;) {
  try {
    fs.closeSync(fs.openSync(logs + "/${provider}-n-" + n, "wx"));
    break;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    n += 1;
  }
}
function usageFor(parent, current, count = n) {
  const file = id => logs + "/${provider === "agy" ? "agy-conversation" : "codex-thread"}-" + id + ".json";
  const earlier = parent !== null && fs.existsSync(file(parent)) ? JSON.parse(fs.readFileSync(file(parent), "utf8")) : {};
  const own = Object.fromEntries(Object.entries(${JSON.stringify(USAGE)}).map(([key, value]) => [key, value * count]));
  const total = Object.fromEntries(Object.entries(own).map(([key, value]) => [key, (earlier[key] || 0) + value]));
  if (current) fs.writeFileSync(file(current), JSON.stringify(total));
  return { own, total };
}
const say = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
function startTurn(event) {
  if (turn.hang) fs.appendFileSync(logs + "/${provider}-hanging", process.pid + "\\n");
  if (turn.breakLaunch) {
    fs.rmSync(turn.breakLaunch);
    fs.mkdirSync(turn.breakLaunch);
  }
  if (event) say(event);
  if (turn.hang) {
    Bun.sleepSync(30000);
    process.exit(4);
  }
}
${respond}
if (turn.stderr) process.stderr.write(turn.stderr);
process.exit(turn.exit || 0);
`,
  );
}

export interface ProviderCall {
  role: string;
  args: string[];
  env: Record<string, unknown>;
  n: number;
  own: Usage;
  total: Usage;
}

export const providerCalls = (f: Fixture, name: "agy" | "codex") =>
  logLines(f, `${name}-calls`).map((line) => {
    const at = line.indexOf(" ");
    return { role: line.slice(0, at), ...JSON.parse(line.slice(at + 1)) };
  });
