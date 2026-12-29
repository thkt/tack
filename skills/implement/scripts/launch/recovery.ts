type Action =
  "start" | "resume" | "ask" | "retry" | "scoping" | "report" | "verify";
export const guide = (action: Action, condition: string, args?: string[]) => ({
  action,
  condition,
  args,
});
export type Problem = {
  reason: string;
  condition?: import("./preflight.ts").Condition;
  detail: string;
  next?: ReturnType<typeof guide> & { pull?: number; url?: string };
};
export interface Result extends Record<string, unknown> {
  ok: boolean;
  next?: Problem["next"];
}
export const resumeWith = (
  worktree: string,
  condition = "same-worktree",
  ...args: string[]
) => guide("resume", condition, ["resume", worktree, ...args]);
export type Recovery = "repair" | "continue" | "fresh" | "published";
export const recoverWith = (
  worktree: string,
  step: Recovery,
  condition: string,
  action: "ask" | "verify" | "resume" = "ask",
  ...flags: string[]
) =>
  guide(action, condition, ["resume", worktree, "--recover", step, ...flags]);
export const failedCheckStep = (
  worktree: string,
  detail: string,
  canResume: boolean,
): Problem => ({
  reason: "check-failed",
  detail,
  next: canResume
    ? resumeWith(worktree)
    : recoverWith(worktree, "continue", "check-retry"),
});

export const unverifiedCheck = (
  detail: string,
  next?: Problem["next"],
): Problem => ({ reason: "check-unverified", detail, next });

export const captureUnavailable = (
  detail: string,
  ...recovery: [] | [string, "capture-environment" | "capture-script"]
): Problem => ({
  reason: "capture-unavailable",
  detail,
  next: recovery.length ? resumeWith(...recovery) : undefined,
});

export const requirementsChanged = (
  detail: string,
  phase: "agreement" | "execution",
): Problem => ({
  reason: "requirements-changed",
  detail,
  next:
    phase === "execution" ? guide("verify", "open-agreed-issue") : undefined,
});

export const retryRead = guide("retry", "remote-access");

export const stopped = (
  action: string,
  { reason, detail, next }: Problem,
  extra: Record<string, unknown> = {},
): Result => ({
  action,
  ok: false,
  ...extra,
  reason,
  detail,
  next: next ?? guide("ask", "human-decision"),
});

export const mismatch = () =>
  stopped("resume", {
    reason: "confirmation-mismatch",
    detail: "The confirmed version no longer matches.",
  });

export const verifyChange = (worktree: string) =>
  guide("verify", "intended-diff", ["resume", worktree]);
