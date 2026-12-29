import { reviewedAt } from "../../scripts/review/decisions.ts";
import {
  execute,
  gateDirOf,
  preflight,
  prepareWorktree,
  type PrepareCall,
  runLogged,
  withLock,
} from "../../scripts/launch.ts";
import { continueWork, nextOf } from "../../scripts/workflow.ts";
import {
  sha256,
  stopped,
  type Result,
  type WorktreeCall,
} from "../../scripts/launch-state.ts";
import {
  implement,
  rejoin,
  review,
  repair,
  reread,
  finalize,
  inspect,
} from "../../scripts/actions.ts";
import { agree } from "../../scripts/agreement.ts";
import { reviewedChangeOf, publishable } from "../../scripts/publish/pulls.ts";
import {
  body,
  deliveryBody,
  rememberDelivery,
} from "../../scripts/publish/body.ts";
import { publish, published } from "../../scripts/publish/publish.ts";
import { verifyPublication } from "../../scripts/publish/checks.ts";
import { capture } from "../../scripts/capture/capture.ts";

const steps = {
  implement,
  rejoin,
  review,
  finalize(call: WorktreeCall) {
    const next = nextOf(call.worktree, reviewedAt(call.worktree), "run");
    if (next.kind === "finalize") return finalize(next);
    if (next.kind === "done") return { action: "finalize", ok: true };
    return stopped(
      "finalize",
      next.kind === "stop"
        ? next
        : { reason: "not-accepted", detail: next.action },
    );
  },
  repair,
  reread,
  continue: continueWork,
  inspect,
  agree,
  body(
    call: WorktreeCall & { submission?: Parameters<typeof publish>[1] },
  ): Result {
    const facts = reviewedChangeOf(call.worktree, "inspect");
    const request = body(facts);
    if ("reason" in facts || !call.submission || !request.ok) return request;
    const built = deliveryBody(facts, call.submission);
    if ("reason" in built) return stopped("body", built);
    rememberDelivery(facts.prepared, built);
    const { agreement: _, evidence: _e, ...fields } = request;
    return { ...fields, body: built.text, body_digest: sha256(built.text) };
  },
  publish: (
    call: WorktreeCall & { submission?: Parameters<typeof publish>[1] },
  ) => publish(call, call.submission ?? { id: "", input: "" }),
  publishable,
  published,
  verify: verifyPublication,
  capture,
} satisfies Record<string, (call: WorktreeCall) => Result | Promise<Result>>;

export type PrepareOptions = Partial<PrepareCall>;
export interface WorktreeStep extends Partial<WorktreeCall> {
  submission?: Parameters<typeof publish>[1];
  action: keyof typeof steps | "run";
  worktree: string;
}
type Step =
  | WorktreeStep
  | { action: "preflight"; repo: string }
  | (PrepareCall & { action: "prepare" });

export type LaunchStep =
  Step | { action: "plan"; worktree: string; running: boolean };

function exercise(input: Step) {
  return execute(async () => {
    if (input.action === "preflight") return preflight(input.repo);
    if (input.action === "prepare") return prepareWorktree(input);
    const { action } = input;
    const dir = gateDirOf(input.worktree);
    const invoke = async () => {
      if (action !== "run") return steps[action](input);
      if (!dir) throw Error("run requires a prepared worktree");
      const { target: _, ...result } = await runLogged(input, dir);
      return result;
    };
    return dir ? withLock(action, input, dir, invoke) : invoke();
  }, input.action === "run");
}

const input: LaunchStep = JSON.parse(process.argv[2]);
if (input.action === "plan") {
  const { worktree, running } = input;
  console.log(
    JSON.stringify(
      nextOf(worktree, reviewedAt(worktree), running ? "run" : "inspect"),
    ),
  );
} else process.exitCode = await exercise(input);
