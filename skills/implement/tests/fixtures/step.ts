import { digestOf, openIssueOf } from "../../scripts/launch/issue.ts";
import { reviewedAt } from "../../scripts/review/records.ts";
import {
  execute,
  existingGate,
  start,
  runLogged,
  withLock,
} from "../../scripts/launch.ts";
import { prepareWorktree } from "../../scripts/launch/workspace.ts";
import { continueWork, nextOf } from "../../scripts/launch/workflow.ts";
import {
  notPrepared,
  type Restrictions,
  sha256,
  type WorktreeCall,
} from "../../scripts/launch/state.ts";
import { stopped, type Result } from "../../scripts/launch/recovery.ts";
import { implement } from "../../scripts/implement.ts";
import { rejoin, repair, reread } from "../../scripts/launch/rounds.ts";
import { review } from "../../scripts/review/run.ts";
import { finalize } from "../../scripts/launch/finalize.ts";
import { inspect } from "../../scripts/launch/inspect.ts";
import { agree } from "../../scripts/launch/agreement.ts";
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
  agree({ worktree, restrictions }: WorktreeCall) {
    const prepared = reviewedAt(worktree);
    if (!prepared) return stopped("agree", notPrepared(worktree));
    const { issue, repository, base } = prepared.launch;
    const opened = openIssueOf(issue, repository, worktree);
    if ("reason" in opened) return stopped("agree", opened);
    const { found } = opened;
    return agree(
      prepared,
      {
        issue_digest: digestOf(found),
        title: found.title,
        verification: { body: String(found.body), base },
      },
      restrictions,
    );
  },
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

type PrepareCall = { repo: string; issue: number; restrictions?: Restrictions };
export type PrepareOptions = Partial<PrepareCall>;
export interface WorktreeStep extends Partial<WorktreeCall> {
  submission?: Parameters<typeof publish>[1];
  action: keyof typeof steps | "run";
  worktree: string;
}
type Step = WorktreeStep | (PrepareCall & { action: "prepare" });

export type LaunchStep =
  Step | { action: "plan"; worktree: string; running: boolean };

function exercise(input: Step) {
  return execute(async () => {
    if (input.action === "prepare") {
      const started = start([String(input.issue), "--repo", input.repo]);
      if (!started || "ok" in started) return started;
      return prepareWorktree(started.ready, input.restrictions);
    }
    const { action } = input;
    const dir = existingGate(input.worktree)?.dir;
    const invoke = async () => {
      if (action !== "run") return steps[action](input);
      if (!dir) throw Error("run requires a prepared worktree");
      const {
        target: _,
        summarize: _summarize,
        ...result
      } = await runLogged(input, dir);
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
