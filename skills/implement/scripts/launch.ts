#!/usr/bin/env bun
/// <reference types="node" />
import { exactRoot, workspaceOf, sourceOf } from "./workspace.ts";
import { stageTimingOf, timeWorkflow } from "./stage-timing.ts";
import { warningOf } from "./usage.ts";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { checkTurn, legacyPass, checkFailure } from "./check.ts";
import {
  gateLocation,
  git,
  treeHash,
  LAUNCH_FILE,
} from "../../_lib/gate_record.ts";
import { endAll } from "./claude-child.ts";
import { type HolderStop, hold } from "./holders.ts";
import {
  listOf,
  runShown,
  exitOf,
  fetchSubmodules,
  installDependencies,
  objectOf,
  preparedAt,
  digestOf,
  gateAt,
  isDigest,
  isProvider,
  type Launch,
  type Restrictions,
  msFromEnv,
  publishTargetOf,
  type Result,
  setHolding,
  guide,
  resumeWith,
  type Recovery,
  retryRead,
  type Problem,
  stopped,
  openIssueOf,
  type WorktreeCall,
  sha256,
  writeLaunch,
} from "./launch-state.ts";
import { capture } from "./capture.ts";
import { endCommands } from "./command-group.ts";
import {
  fetchBase,
  checkDetailsOf,
  remoteRepository,
} from "../../_lib/repository.ts";
import { requirementsOf } from "../../_lib/issue.ts";
import { decide } from "./decisions.ts";
import { recordProblem, reviewOrderProblem } from "./review-history.ts";
import {
  continueWork,
  implement,
  inspect,
  repair,
  review,
  runFields,
} from "./turns.ts";
import {
  agree,
  body,
  publish,
  publishable,
  published,
  ready,
} from "./publish.ts";
import { cleanupOnExit, sweepTempDirs } from "../../_lib/sweep-temp-dirs.ts";

const DESCRIPTION = /^[a-z0-9]+(-[a-z0-9]+){1,3}$/;

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

type Flags = Record<string, string>;

const readFlags = (
  argv: string[],
  allowed: readonly string[],
  switches: readonly string[],
): Flags | null => {
  const flags: Flags = {};
  for (let index = 0; index < argv.length;) {
    const [name, value] = [argv[index], argv[index + 1]];
    if (Object.hasOwn(flags, name)) return null;
    if (switches.includes(name)) {
      flags[name] = "";
      index += 1;
      continue;
    }
    if (!allowed.includes(name) || value === undefined || value === "")
      return null;
    flags[name] = value;
    index += 2;
  }
  return flags;
};

const descriptionOf = (title: string): string | null => {
  const words = (
    title
      .replace(/^\[\w+\]/, "")
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? []
  ).slice(0, 4);
  return words.length >= 2 ? words.join("-") : null;
};

const LIMITS = ["--no-publish", "--require-check"];
const verificationOptions = [
  ["check_required", "--require-check"],
  ["capture_required", "--capture"],
] as const;
function restrictionsOf(
  flags: Record<string, string>,
  requirements?: Result,
): Restrictions {
  const limits: Restrictions = {};
  if ("--no-publish" in flags) limits.no_publish = true;
  if ("--allow-publish" in flags) limits.no_publish = false;
  for (const [key, flag] of verificationOptions)
    if (flag in flags || requirements?.[key]) limits[key] = true;
  return limits;
}

export interface PrepareCall {
  restrictions?: Restrictions;
  repo: string;
  issue: number;
  description?: string;
  base?: string;
}

interface Plan {
  repository: string;
  baseBranch: string;
  branch: string;
  worktree: string;
  issueDigest: string;
}

const prepareStop = (issue: number, problem: Problem): Result =>
  stopped("prepare", problem, { issue });

type OpenIssue = Exclude<ReturnType<typeof openIssueOf>, Problem>;
type ExpectedIssue = {
  repository: string;
  issueDigest: string;
  verification: unknown;
};

const planOf = (
  { repo, issue, description }: PrepareCall,
  expected?: ExpectedIssue,
  confirmed?: OpenIssue,
): Plan | Result => {
  const source = remoteRepository(repo);
  if ("reason" in source) return prepareStop(issue, source);
  const { repository } = source;
  if (expected && expected.repository !== repository) return mismatch();
  if (confirmed && confirmed.found.number !== issue) return mismatch();
  const opened = confirmed ?? openIssueOf(issue, repository, repo);
  if ("reason" in opened) return prepareStop(issue, opened);
  const { found, type } = opened;
  const words = description ?? descriptionOf(found.title);
  if (words === null) {
    return prepareStop(issue, {
      reason: "no-description",
      next: guide(
        "retry",
        "小文字の英単語 2〜4 語をハイフンで結び --description に渡す。",
      ),
      detail: `The title of Issue #${issue} has fewer than 2 English words; pass --description.`,
    });
  }
  const target = publishTargetOf(repository, repo);
  if ("reason" in target) return prepareStop(issue, target);
  const branch = `${type}/${issue}-${words}`;
  const worktree = workspaceOf(repo, issue);
  if (!worktree) return mismatch();
  return {
    repository,
    baseBranch: target.defaultBranch,
    branch,
    worktree,
    issueDigest: digestOf(found),
  };
};

export const preflight = (directory: string): Result => {
  const repo = exactRoot(directory);
  if (!repo)
    return stopped("preflight", {
      reason: "repo-unreadable",
      detail: `No worktree at ${directory}.`,
    });
  const source = remoteRepository(repo);
  if ("reason" in source) return stopped("preflight", source);
  const target = publishTargetOf(source.repository, repo);
  if ("reason" in target) return stopped("preflight", target);
  const base = fetchBase(repo, target.defaultBranch);
  if (typeof base !== "string")
    return stopped("preflight", { ...base, next: retryRead });
  try {
    const { command: check } = checkDetailsOf(repo, base);
    return {
      action: "preflight",
      ok: true,
      repo,
      repository: source.repository,
      base_branch: target.defaultBranch,
      base,
      check,
    };
  } catch (error) {
    return stopped("preflight", {
      reason: "fetch-failed",
      next: retryRead,
      detail: String(error),
    });
  }
};

const keepWorktree = guide(
  "ask",
  "残った branch・worktree と失敗箇所を示す。再開せず、削除や再作成は人が決める。",
);

const createWorktree = (
  { repo, issue, restrictions, base: expected }: PrepareCall,
  { repository, baseBranch, branch, worktree }: Plan,
): string | Result => {
  const restart = (instruction: string) =>
    guide("start", instruction, [
      "start",
      `https://github.com/${repository}/issues/${issue}`,
      "--repo",
      repo,
      ...(restrictions?.no_publish ? ["--no-publish"] : []),
    ]);
  const inspectExisting = restart(
    "同じ Issue の記録と branch を照合する。不一致や記録の欠落は削除せず人に示す。",
  );
  const base = fetchBase(repo, baseBranch);
  if (typeof base !== "string")
    return prepareStop(issue, { ...base, next: retryRead });
  if (expected && base !== expected)
    return prepareStop(issue, {
      reason: "base-changed",
      next: restart(
        "start から依頼先と検査条件を確認し直す。要求・範囲・完了条件を変える場合だけ /scoping に戻す。",
      ),
      detail: `Expected ${expected}, found ${base}. Repeat start.`,
    });
  if (
    git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo) !==
    null
  ) {
    return prepareStop(issue, {
      reason: "branch-exists",
      next: inspectExisting,
      detail: `The branch ${branch} already exists in ${repo}.`,
    });
  }
  if (existsSync(worktree))
    return prepareStop(issue, {
      reason: "worktree-exists",
      next: inspectExisting,
      detail: `${worktree} already exists.`,
    });
  const added = runShown(
    "git",
    ["-C", repo, "worktree", "add", "-b", branch, worktree, base],
    repo,
  );
  if (added.status === 0 && git(["rev-parse", "HEAD"], worktree) === base)
    return base;
  return prepareStop(issue, {
    reason: "worktree-failed",
    next: keepWorktree,
    detail: `git worktree add for ${branch} at ${worktree} ${exitOf(added)}.`,
  });
};

export const prepare = (call: PrepareCall, expected?: ExpectedIssue): Result =>
  prepareWorktree(call, expected);

const prepareWorktree = (
  call: PrepareCall,
  expected?: ExpectedIssue,
  confirmed?: OpenIssue,
): Result => {
  sweepTempDirs();
  const repo = exactRoot(call.repo);
  if (!repo)
    return prepareStop(call.issue, {
      reason: "repo-unreadable",
      detail: "Select the exact Git root.",
    });
  const plan = planOf({ ...call, repo }, expected, confirmed);
  if ("ok" in plan) return plan;
  if (expected && plan.issueDigest !== expected.issueDigest) return mismatch();
  const base = createWorktree({ ...call, repo }, plan);
  if (typeof base !== "string") return base;
  const { issue } = call;
  const { repository, baseBranch, branch, worktree, issueDigest } = plan;
  const kept = `The worktree ${worktree} and the branch ${branch} are left in place.`;
  const submoduleFailure = fetchSubmodules(worktree);
  if (submoduleFailure !== null)
    return prepareStop(issue, {
      reason: "submodule-failed",
      next: keepWorktree,
      detail: `${submoduleFailure}. ${kept}`,
    });
  const installFailure = installDependencies(worktree);
  if (installFailure !== null)
    return prepareStop(issue, {
      reason: "install-failed",
      next: keepWorktree,
      detail: `${installFailure}. ${kept}`,
    });
  const gate = gateLocation(worktree);
  if (gate === null)
    return prepareStop(issue, {
      reason: "worktree-failed",
      next: keepWorktree,
      detail: `git could not locate the record directory of ${worktree}. ${kept}`,
    });
  mkdirSync(gate.dir, { recursive: true });
  const launch: Launch = {
    ...call.restrictions,
    issue,
    repository,
    branch,
    base,
    base_branch: baseBranch,
    issue_digest: issueDigest,
  };
  writeLaunch(join(gate.dir, LAUNCH_FILE), {
    ...launch,
    verification: expected?.verification,
  });
  return {
    action: "prepare",
    ok: true,
    issue,
    branch,
    worktree,
    base,
    ...(call.restrictions?.capture_required
      ? { capture_script: join(gate.dir, "capture.ts") }
      : {}),
  };
};

const recovery: Record<
  Recovery,
  (call: WorktreeCall) => Result | Promise<Result>
> = {
  fresh: (call) => implement({ ...call, fresh: true }),
  review,
  repair,
  continue: continueWork,
  capture,
  published,
};

const USAGE =
  "usage: launch.ts start <issue> [--repo <path>] [--no-publish]\n" +
  "       launch.ts resume <worktree> [--decide <id> <key> require|waive <reason> | --agree <id> | --publish <id> | --verify <id> | --ready <id> | --resume-partial <id> | --run-id <id> | --inspect local|publication | --recover " +
  Object.keys(recovery).join("|") +
  "] [--capture] [--require-check] [--no-publish] [--allow-publish] [--description <words>] [--media-checked <id>] [--model <name>] [--effort <level>] [--provider claude|codex|agy]\n";

export const gateDirOf = (worktree: string): string | null => {
  const gate = gateAt(worktree);
  return gate !== null &&
    statSync(gate.dir, { throwIfNoEntry: false })?.isDirectory()
    ? gate.dir
    : null;
};

const holderStopped = (
  action: string,
  call: WorktreeCall,
  { reason, detail, holder }: HolderStop,
): Result => {
  const extra = action === "run" ? runFields(call) : {};
  const next =
    reason === "busy"
      ? guide("retry", "別の launch.ts を止めず、終了を待ってから呼び直す。")
      : reason === "holder-write-failed"
        ? guide(
            "retry",
            "記録先の権限を確認する。許可がある場合だけ sandbox 外で呼び直す。",
          )
        : guide("ask", "残った process の停止や記録の削除は人が決める。");
  return stopped(
    action,
    { reason, detail, next },
    holder === undefined ? extra : { ...extra, holder },
  );
};

export const runLogged = async (
  call: WorktreeCall,
  gateDir: string,
): Promise<Result> => {
  const failed = (error: unknown) =>
    stopped("run", { reason: "log-failed", detail: String(error) });
  let dir: string;
  try {
    dir = mkdtempSync(join(gateDir, `run-${Date.now()}-${process.pid}-`));
    writeFileSync(join(dir, "progress.jsonl"), "", { flag: "wx" });
  } catch (error) {
    return failed(error);
  }
  const onExit = (code: number) => {
    if (code !== 143) return;
    const run_id = basename(dir);
    const next = resumeWith(
      call.worktree,
      "今回の中断記録だけを照合する。",
      "--run-id",
      run_id,
    );
    writeSync(2, `${JSON.stringify({ run_id, next })}\n`);
  };
  process.once("exit", onExit);
  const { runRounds } = await import("./rounds.ts");
  const result = await runRounds(call, join(dir, "progress.jsonl")).finally(
    () => process.off("exit", onExit),
  );
  try {
    writeFileSync(join(dir, "result.json"), `${JSON.stringify(result)}\n`, {
      flag: "wx",
    });
  } catch (error) {
    return { ...result, ...failed(error) };
  }
  return result;
};

const confirmation = (...values: unknown[]) => sha256(JSON.stringify(values));
const mismatch = () =>
  stopped("resume", {
    reason: "confirmation-mismatch",
    detail:
      "The confirmed version no longer matches. Check the source clone, origin, Issue, sibling and legacy worktrees and PR before resuming.",
  });

const currentWorktree = (worktree: string) => {
  const prepared = preparedAt(worktree);
  if (
    !prepared ||
    prepared.gate.root !== worktree ||
    git(["branch", "--show-current"], worktree) !== prepared.launch.branch
  )
    return null;
  return prepared;
};

const start = ([input, ...options]: string[]):
  { plan: Result; opened: OpenIssue } | Result | null => {
  const flags = readFlags(options, ["--repo"], ["--no-publish"]);
  const match =
    /^(?:https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/|#)?([1-9]\d*)\/?$/.exec(
      input,
    );
  if (!flags || !match || !Number.isSafeInteger(Number(match[2]))) return null;
  const issue = Number(match[2]);
  const base = preflight(flags["--repo"] ?? ".");
  if (!base.ok) return base;
  const repo = String(base.repo);
  const repository = String(base.repository);
  if (match[1] && match[1].toLowerCase() !== repository.toLowerCase()) {
    return stopped("start", {
      reason: "repository-mismatch",
      detail: `${input} does not belong to ${repository}.`,
    });
  }
  const opened = openIssueOf(issue, repository, repo, "start");
  if ("reason" in opened) return stopped("start", opened);
  const { title, body, comments, url } = opened.found;
  if (!Array.isArray(comments))
    return stopped("start", {
      reason: "issue-unreadable",
      detail: "Missing Issue comments.",
    });
  const worktree = workspaceOf(repo, issue);
  if (!worktree) return mismatch();
  const existing = currentWorktree(worktree);
  if (
    existsSync(worktree) &&
    (!existing ||
      existing.launch.repository !== repository ||
      existing.launch.issue !== issue)
  )
    return mismatch();
  const limits = "--no-publish" in flags ? ["--no-publish"] : [];
  const requirements = requirementsOf(String(body));
  const issueDigest = digestOf(opened.found);
  const state = confirmation(existing?.stored);
  const id = confirmation(base, issue, issueDigest, comments, state, limits);
  const instruction = [
    requirements.missing_sections.length &&
      `見出し不足（${requirements.missing_sections.join("、")}）。本文で同等の条件を特定できなければ合意前に人に確認する。`,
    "題と本文を合意の根拠にする。コメントだけの決定や矛盾は人に確認し、要求・範囲・完了条件を変える場合だけ /scoping に戻す。調査仮説は実装担当だけに渡し、検証担当の初回入力は verification だけにする。",
    "検証方法と担当を公開前・公開後・マージ後に分ける。必須の検査が check: null なら準備か代替手段を確認する。CI だけで検証する条件は check: null でも戻さない。",
    !requirements.check_required &&
      "ローカル検査が必須なら --require-check を追加。",
    !requirements.capture_required &&
      "画面変更か必要媒体があれば --capture を追加。",
    existing?.launch.no_publish &&
      !limits.length &&
      "公開禁止の解除を明示的に依頼された場合だけ --allow-publish を追加。",
    !existing &&
      !descriptionOf(title) &&
      "--description に小文字の英単語 2〜4 語をハイフンで結んで渡す。",
  ]
    .filter(Boolean)
    .join("");
  const plan = {
    ...base,
    ...requirements,
    action: "start",
    verification: { body, base: existing?.launch.base ?? base.base },
    confirmation: id,
    state_digest: state,
    worktree,
    issue,
    title,
    body,
    comments,
    url,
    issue_digest: issueDigest,
    existing: !!existing,
    no_publish: !!limits.length || !!existing?.launch.no_publish,
    ...(existing && {
      inspect: {
        local: ["resume", worktree, "--inspect", "local"],
        publication: ["resume", worktree, "--inspect", "publication"],
      },
    }),
    next: resumeWith(
      worktree,
      instruction,
      "--agree",
      id,
      ...limits,
      ...verificationOptions.flatMap(([key, flag]) =>
        requirements[key] ? [flag] : [],
      ),
    ),
  };
  return { plan, opened };
};

const verifyDraft = async (
  call: WorktreeCall,
  switchNow = false,
): Promise<Result> => {
  const { worktree } = call;
  const version = preparedAt(worktree)?.stored;
  const checked = await ready(call, !switchNow);
  if (checked.switched !== undefined) return checked;
  if (
    !checked.ok &&
    checked.reason !== "checks-pending" &&
    checked.reason !== "media-unverified"
  )
    return checked;
  const flag = checked.ok ? "--ready" : "--verify";
  const media =
    checked.reason === "media-unverified"
      ? ["--media-checked", String(checked.confirmation)]
      : call.mediaChecked
        ? ["--media-checked", call.mediaChecked]
        : [];
  const instruction = checked.ok
    ? "公開後の担当分がすべて合格した場合だけ ready にする。未確認・不合格なら draft のまま人に示す。"
    : checked.reason === "checks-pending"
      ? "CI 完了後に再確認する。"
      : "ログイン済みの PR 画面で同じ commit の全媒体の表示・再生を照合する。一致した場合だけ再開する。";
  return {
    ...checked,
    next: resumeWith(
      worktree,
      instruction,
      flag,
      confirmation(flag, worktree, version, media[1]),
      ...media,
    ),
  };
};

const localReport = (
  summary: Record<string, unknown>,
  detailed: boolean,
  runId?: string,
): string => {
  const publication = objectOf(summary.last_publication);
  const text = (value: unknown) =>
    typeof value === "string" ? value : "未確認";
  const {
    worktree,
    branch,
    head,
    verdicts,
    recorded_runs,
    interrupted,
    unresolved,
    review_gaps,
  } = summary;
  const lines = [
    `作業場所 ${text(worktree)}（${text(branch)}）`,
    `手元 ${text(head)}`,
    publication
      ? `最終公開 ${text(publication.commit)} ${text(publication.url)}`
      : "公開記録なし",
    `各巡の判定 ${Array.isArray(verdicts) && verdicts.length ? verdicts.map((value) => value ?? "未確認").join(" → ") : "未確認"}`,
    `レビュー対象の検査 ${text(summary.review_check)}`,
  ];
  if (summary.parallel_runs === null) lines.push("並行担当の終了理由は未確認");
  if (Array.isArray(summary.parallel_runs)) {
    for (const run of summary.parallel_runs) {
      for (const side of ["implementation", "verification"]) {
        const outcome = objectOf(objectOf(run)?.[side]);
        const elapsed =
          typeof outcome?.elapsed_ms === "number"
            ? outcome.elapsed_ms
            : "未確認";
        const wait =
          typeof outcome?.worker_ms === "number"
            ? `、担当待ち ${outcome.worker_ms} ms`
            : "";
        const check =
          typeof outcome?.check_ms === "number"
            ? `、訂正後の検査 ${outcome.check_ms} ms`
            : "";
        const recovery =
          typeof outcome?.recovery === "string" ? outcome.recovery : "";
        lines.push(
          `第${typeof run?.attempt === "number" ? run.attempt : "?"}回 ${side} ${text(outcome?.stage)} ${text(outcome?.reason)}（${text(outcome?.checkpoint)}、${elapsed} ms${wait}${check}）${recovery}`,
        );
      }
    }
  }
  if (Array.isArray(summary.parallel_timing))
    for (const row of summary.parallel_timing) {
      if (row.elapsed_ms !== null)
        lines.push(
          `第${row.attempt}回 並行区間 ${row.elapsed_ms} ms、担当別の合計 ${row.combined_ms} ms、実装側の合流待ち ${row.implementation_wait_ms} ms、検証側の合流待ち ${row.verification_wait_ms} ms`,
        );
      if (row.implementation_reused || row.verification_reused)
        lines.push(
          `第${row.attempt}回 再利用 ${[row.implementation_reused && "実装", row.verification_reused && "独立検証"].filter(Boolean).join("・")}`,
        );
    }
  if (objectOf(summary.last_check)?.outcome === "failed")
    lines.push("直近のローカル検査は失敗");
  if (Array.isArray(recorded_runs)) {
    recorded_runs.forEach(({ provider, cost_usd, usage }, i) =>
      lines.push(
        `実行 ${i + 1}（${provider}） ${typeof cost_usd === "number" ? cost_usd + " USD" : (JSON.stringify(usage) ?? "未確認")}`,
      ),
    );
  } else lines.push("実行別の費用・使用量は未確認");
  const total =
    typeof summary.review_output_tokens === "number"
      ? summary.review_output_tokens
      : null;
  if (Array.isArray(summary.usage_history) && summary.usage_history.length) {
    for (const {
      action,
      side,
      round,
      duration_ms,
      role,
      prompt_bytes,
      input_tokens,
      cached_input_tokens,
      output_tokens,
      cost_usd,
    } of summary.usage_history) {
      const usage = [
        typeof prompt_bytes === "number" && `プロンプト ${prompt_bytes} B`,
        typeof input_tokens === "number" && `入力 ${input_tokens} トークン`,
        typeof cached_input_tokens === "number" &&
          `キャッシュ ${cached_input_tokens} トークン`,
      ].filter(Boolean);
      lines.push(
        `${action} ${side ?? (role !== action ? role : "") ?? ""}第${round}巡 ${duration_ms} ms、${usage.length ? usage.join("、") + "、" : ""}${output_tokens === null ? "出力未取得（集計対象外）" : output_tokens + " 出力トークン"}${cost_usd === null ? "" : "、" + cost_usd + " USD"}`,
      );
    }
    lines.push(`初回レビュー以降の出力（取得分） ${total ?? "未確認"}`);
    const warning = warningOf(total);
    if (warning) lines.push(warning);
  }
  const timing = objectOf(summary.stage_timing);
  if (detailed && timing) {
    const duration = (value: unknown) =>
      typeof value === "number" ? `${value} ms` : "計測不能";
    lines.push(
      `工程別の時間・回数 ${text(timing.status)}、合流・最終検査の実行区間 ${duration(timing.active_ms)}、試行間の空白 ${duration(timing.between_attempts_ms)}、うち起動をまたぐ空白 ${duration(timing.between_invocations_ms)}`,
    );
    const workflow = objectOf(timing.workflow);
    if (workflow)
      lines.push(
        `準備後のフロー全体の実行区間 ${duration(workflow.active_ms)}、再開までの空白 ${duration(workflow.between_attempts_ms)}`,
      );
    if (Array.isArray(timing.history))
      for (const row of timing.history) {
        if (row.stage !== "workflow" || !row.counters) continue;
        const c = row.counters;
        lines.push(
          `起動 ${row.invocation}、Git ${c.git_count} 回 ${duration(c.git_ms)}、照合の再利用 ${c.mapping_reused} 回、最終検査の再利用 ${c.check_reused} 回`,
        );
      }
    if (Array.isArray(timing.stages))
      for (const stage of timing.stages.filter(
        (row) => row.count || row.status === "unknown",
      ))
        lines.push(
          `${stage.stage}: ${stage.count} 回${stage.later_count ? "（後続の起動で " + stage.later_count + " 回）" : ""}、成功 ${stage.passed}、失敗 ${stage.failed}、未完了 ${stage.unfinished}、${stage.status}、${duration(stage.duration_ms)}`,
        );
    if (Array.isArray(timing.history))
      for (const attempt of timing.history.filter(
        (row) => row.stage === "integration" || row.stage === "final-check",
      ))
        lines.push(
          `${attempt.stage} ${attempt.attempt}: ${attempt.status}、${duration(attempt.duration_ms)}`,
        );
  }
  if (runId)
    lines.push(
      `中断分（${runId}） ${interrupted ? JSON.stringify(interrupted) : "未確認"}`,
    );
  if (summary.no_publish) lines.push("公開禁止。未実施の確認と CI は未確認");
  if (Array.isArray(review_gaps) && review_gaps.length)
    lines.push(`レビュー未確認 ${JSON.stringify(review_gaps)}`);
  if (Array.isArray(unresolved) && unresolved.length) {
    lines.push(
      `手元の指摘 ${unresolved.length} 件。unresolved の範囲外の一致も含め、条件・影響・版ごとの観測・再現方法（テストやルールの全文と実行手順）を手元に残す。fails-on-both から原因や発生時期を推定しない。`,
    );
  }
  return lines.join("\n");
};

const refreshCheck = async (worktree: string): Promise<Result | null> => {
  const prepared = currentWorktree(worktree);
  if (!prepared) return mismatch();
  const { stored, launchPath, gate } = prepared;
  const tree = legacyPass(stored);
  if (!tree || tree !== treeHash(worktree)) return null;
  const problem = recordProblem(worktree, stored);
  if (problem) return stopped("resume", problem);
  const check = await checkTurn(
    worktree,
    gate.root,
    stored,
    true,
    gate.dir,
    tree,
  );
  if (!check)
    return stopped("resume", {
      reason: "check-unverified",
      detail:
        "Restore check:feedback and its lockfile to verify the previous result.",
    });
  if (
    confirmation(currentWorktree(worktree)?.stored) !== confirmation(stored) ||
    treeHash(worktree) !== tree
  )
    return mismatch();
  writeLaunch(launchPath, {
    ...stored,
    checks: [...listOf(stored, "checks"), check],
  });
  return check.outcome === "passed"
    ? null
    : stopped("resume", checkFailure(worktree, check));
};

const resume = async ([
  worktree,
  ...options
]: string[]): Promise<Result | null> => {
  if (!worktree || !isAbsolute(worktree)) return null;
  const decision = options[0] === "--decide" ? options.splice(2) : [];
  if (decision.length > 3) return null;
  const modes = [
    "--resume-partial",
    "--decide",
    "--agree",
    "--publish",
    "--verify",
    "--ready",
    "--run-id",
    "--inspect",
    "--recover",
  ];
  const childFlags = ["--provider", "--model", "--effort"];
  const flags = readFlags(
    options,
    [...modes, ...childFlags, "--description", "--media-checked"],
    [...LIMITS, "--allow-publish", "--capture"],
  );
  if (!flags) return null;
  const [mode, extra] = modes.filter((key) => key in flags);
  if (extra) return null;
  if (mode === "--inspect" && !["local", "publication"].includes(flags[mode]))
    return null;
  if (mode === "--recover" && !Object.hasOwn(recovery, flags[mode]))
    return null;
  if (
    mode &&
    !["--inspect", "--recover", "--run-id"].includes(mode) &&
    !isDigest(flags[mode])
  )
    return null;
  if (
    mode &&
    mode !== "--agree" &&
    mode !== "--recover" &&
    childFlags.some((key) => key in flags)
  )
    return null;
  const provider = flags["--provider"];
  const effort = flags["--effort"];
  if (provider !== undefined && !isProvider(provider)) return null;
  if (effort !== undefined && !EFFORTS.includes(effort)) return null;
  if ("--description" in flags && !DESCRIPTION.test(flags["--description"]))
    return null;
  if (
    mode !== "--agree" &&
    ["--allow-publish", "--description", "--capture"].some(
      (key) => key in flags,
    )
  )
    return null;
  if ("--allow-publish" in flags && "--no-publish" in flags) return null;
  if (mode && mode !== "--agree" && LIMITS.some((key) => key in flags))
    return null;
  if (
    "--media-checked" in flags &&
    ((mode !== "--verify" && mode !== "--ready") ||
      !isDigest(flags["--media-checked"]))
  )
    return null;
  const restrictions: Restrictions =
    mode === "--agree" ? {} : restrictionsOf(flags);
  const call: WorktreeCall = {
    worktree,
    provider,
    model: flags["--model"],
    effort,
    mediaChecked: flags["--media-checked"],
    restrictions,
  };
  const preparing = performance.now();
  const existingAgreement = mode === "--agree" && existsSync(worktree);
  let agreement: { plan: Result; opened: OpenIssue } | undefined;
  const confirm = (): Result | null | undefined => {
    const issue = /^implement-([1-9]\d*)$/.exec(basename(worktree))?.[1];
    if (!issue) return null;
    const limits = "--no-publish" in flags ? ["--no-publish"] : [];
    const started = start([issue, "--repo", sourceOf(worktree), ...limits]);
    if (!started || "ok" in started) return started;
    const { plan, opened } = started;
    if (plan.worktree !== worktree || plan.confirmation !== flags[mode])
      return mismatch();
    if (Boolean(plan.existing) !== existingAgreement) return mismatch();
    Object.assign(restrictions, restrictionsOf(flags, plan));
    if (existingAgreement) {
      agreement = started;
    } else {
      if ("--allow-publish" in flags) return null;
      const made = prepareWorktree(
        {
          repo: String(plan.repo),
          issue: Number(issue),
          base: String(plan.base),
          description: flags["--description"],
          restrictions,
        },
        {
          repository: String(plan.repository),
          issueDigest: String(plan.issue_digest),
          verification: plan.verification,
        },
        opened,
      );
      if (!made.ok) return made;
    }
  };
  if (mode === "--agree" && !existingAgreement) {
    const problem = confirm();
    if (problem !== undefined) return problem;
  }
  const dir = gateDirOf(worktree);
  if (!dir) return mismatch();
  const advance = async (): Promise<Result> => {
    const prepared = currentWorktree(worktree);
    if (!prepared) return mismatch();
    const source = sourceOf(worktree);
    if (
      !exactRoot(source) ||
      workspaceOf(source, prepared.launch.issue) !== worktree
    )
      return mismatch();
    const remote = remoteRepository(source);
    if ("reason" in remote || remote.repository !== prepared.launch.repository)
      return mismatch();
    if (mode === "--decide") {
      const problem = recordProblem(worktree, prepared.stored);
      if (problem) return stopped("decide", problem);
      return decide(
        prepared,
        flags[mode],
        decision[0],
        decision[1],
        decision[2],
      );
    }
    if (mode === "--inspect") return publishable(call);
    if (
      legacyPass(prepared.stored) &&
      ["--publish", "--ready", "--verify"].includes(mode)
    ) {
      return stopped("resume", {
        reason: "check-unverified",
        detail: "Resume to recheck the legacy result before publication.",
        next: resumeWith(worktree),
      });
    }
    if (mode === "--recover" && ["review", "published"].includes(flags[mode])) {
      const blocked = await refreshCheck(worktree);
      if (blocked) return blocked;
    }
    if (mode === "--recover" || mode === "--resume-partial") {
      const result =
        mode === "--resume-partial"
          ? await implement({ ...call, resumePartial: flags[mode] })
          : await recovery[flags[mode] as Recovery](call);
      if (!result.ok) return result;
      return {
        ...result,
        next: resumeWith(
          worktree,
          "復旧結果を確認して同じ worktree で再開する。",
        ),
      };
    }
    if (mode === "--ready" || mode === "--verify") {
      if (
        flags[mode] !==
        confirmation(mode, worktree, prepared.stored, call.mediaChecked)
      )
        return mismatch();
      return verifyDraft(call, mode === "--ready");
    }
    if (mode === "--publish") {
      const draft = await body(call, false, false);
      if (!draft.ok) return draft;
      if (
        flags[mode] !==
        confirmation(mode, worktree, prepared.stored, draft.body_digest)
      )
        return mismatch();
      const sent = publish({ ...call, bodyDigest: String(draft.body_digest) });
      if (!sent.ok) return sent;
      return { ...(await verifyDraft(call)), publication: sent };
    }
    const problem = reviewOrderProblem(prepared.stored);
    if (problem) return stopped("resume", problem);
    let reuseScript = false;
    if (agreement) {
      const { plan, opened } = agreement;
      if (plan.state_digest !== confirmation(prepared.stored))
        return mismatch();
      const agreed = agree(
        call,
        String(plan.issue_digest),
        plan.verification,
        opened,
      );
      if (!agreed.ok) return agreed;
      reuseScript =
        !!plan.capture_required &&
        !!prepared.launch.capture_required &&
        !agreed.changed &&
        objectOf(prepared.stored.verification)?.base === prepared.launch.base;
    }
    const script = join(dir, "capture.ts");
    const scriptFile = prepared.launch.capture_required
      ? lstatSync(script, { throwIfNoEntry: false })
      : undefined;
    if (
      (restrictions.capture_required && !reuseScript) ||
      (prepared.launch.capture_required &&
        (!scriptFile?.isFile() || !scriptFile.size))
    ) {
      if (
        !agreement &&
        (restrictions.no_publish || restrictions.check_required)
      ) {
        const problem = recordProblem(worktree, prepared.stored);
        if (problem) return stopped("resume", problem);
        writeLaunch(prepared.launchPath, {
          ...prepared.stored,
          ...restrictions,
        });
      }
      const instruction =
        "capture_script に export default async function ({ browser, output }) { … } を書く。tack の Chromium で worktree のアプリを開き、合意した幅・操作・表示を確かめ、媒体を output 直下に保存する。サーバーは finally で止め、対象 repo に撮影用の依存・設定・媒体を足さない。";
      const next = resumeWith(
        worktree,
        instruction,
        ...childFlags.flatMap((key) => (key in flags ? [key, flags[key]] : [])),
      );
      return {
        action: "resume",
        ok: true,
        worktree,
        capture_script: script,
        next,
      };
    }
    if (legacyPass(prepared.stored)) {
      const blocked = await refreshCheck(worktree);
      if (blocked) return blocked;
    }
    const { report: _, ...result } = await runLogged(call, dir);
    const summary = inspect(call);
    if (!summary.ok) return summary;
    if (!result.ok || result.verdict !== "accepted")
      return { ...result, summary };
    if (summary.no_publish)
      return {
        ...result,
        summary,
        next: guide(
          "report",
          "手元で終了。未実施の確認と CI は未確認と伝える。",
        ),
      };
    if (
      summary.head &&
      objectOf(summary.last_publication)?.commit === summary.head
    )
      return { ...(await verifyDraft(call)), summary };
    const draft = await body(call, false);
    if (!draft.ok) return draft;
    const version = preparedAt(worktree)?.stored;
    const next = resumeWith(
      worktree,
      "公開依頼がある場合だけ進む。summary の最終巡の両レビューと実装の返答を読み、公開前の担当分を実行し、撮影時は last_capture.output を開く。body 全文で評価と根拠、修正と再検証、引き継ぎ、制約と検証不足を照合する。未採用の指摘・範囲外の一致・候補・起票結果の混入、不備や未確認があれば公開せず人に示す。",
      "--publish",
      confirmation("--publish", worktree, version, draft.body_digest),
    );
    return { ...draft, next };
  };
  const localInspection = flags["--inspect"] === "local";
  const report = async () => {
    if (existingAgreement) {
      const problem = confirm();
      if (problem !== undefined) return problem ?? mismatch();
    }
    const preparation =
      mode === "--agree"
        ? { preparation_ms: performance.now() - preparing }
        : {};
    const local = mode === "--run-id" || localInspection;
    const result: Result = local
      ? { action: "inspect", ok: true }
      : mode === "--inspect"
        ? await advance()
        : await timeWorkflow(dir, mode, advance);
    const summary =
      objectOf(result.summary) ??
      inspect({ ...call, runId: flags["--run-id"] });
    if (result.summary && summary.ok)
      Object.assign(summary, stageTimingOf(dir));
    if (local && !summary.ok) return summary as Result;
    if (mode === "--inspect")
      result.next = guide("report", "確認結果を返して終了する。");
    if (mode === "--run-id") {
      result.next = resumeWith(
        worktree,
        "latest_reply を読み、中断分を完了分と分けて報告する。原因解消後だけ再開する。公開の成否が不明なら再送しない。",
      );
    }
    return summary.ok
      ? {
          ...result,
          ...preparation,
          summary,
          local_report: localReport(summary, local, flags["--run-id"]),
        }
      : result;
  };
  return localInspection ? report() : withLock("resume", call, dir, report);
};

export const withLock = async (
  action: string,
  call: WorktreeCall,
  gateDir: string,
  execute: () => Result | Promise<Result>,
) => {
  const held = hold(gateDir, action, call.worktree);
  if ("reason" in held) return holderStopped(action, call, held);
  setHolding(held);
  try {
    return await execute();
  } finally {
    setHolding(null);
    held.release();
  }
};

export async function execute(
  task: () => Promise<Result | null>,
  timed: boolean,
): Promise<number> {
  let stopping = false;
  const handler = () => {
    if (stopping) return;
    stopping = true;
    const commands = endCommands();
    endAll();
    void commands.then(() => {
      cleanupOnExit();
      process.exit(143);
    });
  };
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(name, handler);
  const limit = 2 * 60 * 60 * 1000;
  const timer = timed
    ? setTimeout(
        handler,
        Math.min(limit, msFromEnv("LAUNCH_RUN_TIMEOUT_MS", limit)),
      )
    : undefined;
  const result = await task().finally(() => clearTimeout(timer));
  if (result === null) {
    process.stderr.write(USAGE);
    return 2;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return result.ok ? 0 : 1;
}

if (import.meta.main) {
  const [action, ...args] = process.argv.slice(2);
  process.exitCode = await execute(async () => {
    if (action === "start") {
      const before = performance.now();
      const started = start(args);
      if (!started) return null;
      return {
        ...("ok" in started ? started : started.plan),
        start_ms: performance.now() - before,
      };
    }
    if (action === "resume") return resume(args);
    return null;
  }, action === "resume");
}
