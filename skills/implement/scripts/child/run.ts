import { type Ask } from "../verification/independent.ts";
import { type Phase, recordTurnUsage, type Usage } from "../usage.ts";
import { agyChild } from "./agy.ts";
import {
  type Outcome,
  type ChildRun,
  decodeTurn,
  childResult,
  sessionReplyOf,
} from "./session.ts";
import { claudeChild } from "./claude.ts";
import { codexChild } from "./codex.ts";
import {
  type ChildCall,
  implementedAt,
  type Prepared,
  type WorktreeCall,
} from "../launch/state.ts";
import { holding } from "../launch/lock.ts";
import { type Problem } from "../launch/recovery.ts";
import { type Provider, providerOf } from "./provider.ts";
import { preflight } from "../launch/preflight.ts";
import { implementationSchema, reportSchema } from "../prompts.ts";
import { restoreReviews } from "../review/decisions.ts";

export const CHILD_TIMEOUT_MS = 3_600_000;

export interface ImplementChild {
  outcome: Outcome;
  resumed: boolean;
  baseline: Usage;
}

export interface Implemented extends Prepared {
  implemented: string;
  child: ChildCall;
}

export const childAt = (call: WorktreeCall): Implemented | Problem => {
  const prepared = implementedAt(call.worktree);
  if ("reason" in prepared) return prepared;
  restoreReviews(prepared.stored);
  const provider = providerOf(call, prepared.stored);
  return typeof provider === "string"
    ? { ...prepared, child: { ...call, provider } }
    : provider;
};

export const providers = {
  claude: claudeChild,
  codex: codexChild,
  agy: agyChild,
};

export const runChild = async (
  provider: Provider,
  run: ChildRun,
  launchPath: string,
  phase: Phase,
): Promise<Outcome> => {
  const usagePhase = {
    ...phase,
    role: run.role ?? phase.side ?? phase.action,
    prompt_bytes: Buffer.byteLength(run.prompt),
  };
  const adapter = providers[provider];
  const outcome = await adapter.once({
    ...run,
    role: usagePhase.role,
    side: phase.side,
  });
  holding?.ended();
  const turn = decodeTurn(adapter, outcome, run);
  recordTurnUsage(
    launchPath,
    usagePhase,
    provider,
    turn,
    run,
    outcome.durationMs,
  );
  return childResult(outcome, turn, adapter.command, run.timeoutMs);
};

const implementingRun = ({ worktree, model, effort }: WorktreeCall) => ({
  model,
  effort,
  schema: undefined,
  cwd: worktree,
  timeoutMs: CHILD_TIMEOUT_MS,
});

export const reportingRun = (call: WorktreeCall, action: Phase["action"]) => ({
  ...implementingRun(call),
  schema: action === "implement" ? implementationSchema : reportSchema,
  writeReport: true,
});

export const resumeImplementing = (
  call: ChildCall,
  prompt: string,
  resume: string,
  launchPath: string,
  phase: Phase,
): Promise<Outcome> =>
  runChild(
    call.provider,
    { ...reportingRun(call, phase.action), prompt, resume },
    launchPath,
    phase,
  );

export const verificationTurn =
  (
    prepared: Prepared,
    call: ChildCall,
    prior?: Record<string, unknown> | null,
  ): Ask =>
  async (cwd, prompt, role, evidenceDirs, resume) => {
    prompt = preflight(role, prepared.launch.base, prior) + prompt;
    const outcome = await runChild(
      call.provider,
      { ...implementingRun(call), cwd, prompt, role, evidenceDirs, resume },
      prepared.launchPath,
      { action: "verification", round: 1 },
    );
    const reply = sessionReplyOf(outcome);
    if (typeof reply !== "string")
      return { session_id: reply.session_id, result: reply.result };
    if (outcome.failure) return { ...outcome.failure, detail: reply };
    return {
      reason: outcome.completedWithoutSession
        ? "missing-session"
        : "missing-result",
      detail: reply,
    };
  };
