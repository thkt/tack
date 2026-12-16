#!/usr/bin/env bun
/// <reference types="node" />
import { warningOf } from "./usage.ts";
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { gateLocation, git, LAUNCH_FILE } from "../../_lib/gate_record.ts";
import { endAll } from "./claude-child.ts";
import { type HolderStop, hold } from "./holders.ts";
import { objectOf, preparedAt, digestOf, gateAt, isDigest, isProvider, type Launch, type Restrictions, msFromEnv, publishTargetOf, type Result, setHolding, guide, resumeWith, type Recovery, retryRead, type Problem, stopped, openIssueOf, type WorktreeCall, sha256, writeLaunch } from "./launch-state.ts";
import { designOf, fingerprint } from "./design-plan.ts";
import { capture, endCommands } from "./capture.ts";
import { fetchBase, checkDetailsOf, remoteRepository, runnerOf } from "../../_lib/repository.ts";
import { requirementsOf } from "../../_lib/issue.ts";
import { continueWork, implement, inspect, repair, review, reviewOrderProblem, runFields, runRounds } from "./rounds.ts";
import { agree, body, publish, publishable, published, ready } from "./publish.ts";
import { cleanupOnExit, sweepTempDirs } from "../../_lib/sweep-temp-dirs.ts";

const DESCRIPTION = /^[a-z0-9]+(-[a-z0-9]+){1,3}$/;

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

type Flags = Record<string, string>;

const readFlags = (argv: string[], allowed: readonly string[], switches: readonly string[]): Flags | null => {
  const flags: Flags = {};
  for (let index = 0; index < argv.length; ) {
    const [name, value] = [argv[index], argv[index + 1]];
    if (Object.hasOwn(flags, name)) return null;
    if (switches.includes(name)) {
      flags[name] = "";
      index += 1;
      continue;
    }
    if (!allowed.includes(name) || value === undefined || value === "") return null;
    flags[name] = value;
    index += 2;
  }
  return flags;
};

const runShown = (file: string, args: string[], cwd: string): SpawnSyncReturns<Buffer> =>
  spawnSync(file, args, { cwd, stdio: ["ignore", 2, 2] });

const exitOf = (run: SpawnSyncReturns<Buffer>): string =>
  `exited ${run.status ?? run.error?.message ?? run.signal}; its output is on stderr`;

const descriptionOf = (title: string): string | null => {
  const words = (title.replace(/^\[\w+\]/, "").toLowerCase().match(/[a-z0-9]+/g) ?? []).slice(0, 4);
  return words.length >= 2 ? words.join("-") : null;
};

const fetchSubmodules = (worktree: string): string | null => {
  if (!existsSync(join(worktree, ".gitmodules"))) return null;
  const run = runShown("git", ["submodule", "update", "--init", "--recursive"], worktree);
  return run.status === 0 ? null : `git submodule update --init --recursive ${exitOf(run)}`;
};

const installDependencies = (worktree: string): string | null => {
  const runner = runnerOf(worktree);
  if (runner === null) return null;
  const run = runShown(runner.file, runner.install, worktree);
  return run.status === 0 ? null : `${[runner.file, ...runner.install].join(" ")} ${exitOf(run)}`;
};

const LIMITS = ["--no-publish", "--require-check"];
const restrictionsOf = (flags: Record<string, string>): Restrictions => ({
  ...("--no-publish" in flags ? { no_publish: true } : {}),
  ...("--allow-publish" in flags ? { no_publish: false } : {}),
  ...("--capture" in flags ? { capture_required: true } : {}),
  ...("--require-check" in flags ? { check_required: true } : {}),
});

const worktreeOf = (repo: string, issue: number) => join(repo, ".claude", "worktrees", `implement-${issue}`);

interface PrepareCall {
  restrictions?: Restrictions;
  repo: string;
  issue: number;
  description?: string;
  base?: string;
}

interface Plan {
  design?: Launch["design"];
  repository: string;
  baseBranch: string;
  branch: string;
  worktree: string;
  issueDigest: string;
}

const prepareStop = (issue: number, problem: Problem): Result =>
  stopped("prepare", problem, { issue });

const planOf = ({ repo, issue, description }: PrepareCall): Plan | Result => {
  const source = remoteRepository(repo);
  if ("reason" in source) return prepareStop(issue, source);
  const { repository } = source;
  const opened = openIssueOf(issue, repository, repo);
  if ("reason" in opened) return prepareStop(issue, opened);
  const { found, type } = opened;
  const words = description ?? descriptionOf(found.title);
  if (words === null) {
    return prepareStop(issue, { reason: "no-description", next: guide("retry", "小文字の英単語 2〜4 語をハイフンで結び --description に渡す。"), detail: `The title of Issue #${issue} has fewer than 2 English words; pass --description.` });
  }
  const target = publishTargetOf(repository, repo);
  if ("reason" in target) return prepareStop(issue, target);
  const branch = `${type}/${issue}-${words}`;
  const worktree = worktreeOf(repo, issue);
  try {
    return { repository, baseBranch: target.defaultBranch, branch, worktree, issueDigest: digestOf(found), design: designOf(String(found.body)) };
  } catch (error) {
    return prepareStop(issue, { reason: "invalid-design", detail: String(error) });
  }
};

export const preflight = (directory: string): Result => {
  const repo = git(["rev-parse", "--show-toplevel"], directory);
  if (!repo) return stopped("preflight", { reason: "repo-unreadable", detail: `No worktree at ${directory}.` });
  const source = remoteRepository(repo);
  if ("reason" in source) return stopped("preflight", source);
  const target = publishTargetOf(source.repository, repo);
  if ("reason" in target) return stopped("preflight", target);
  const base = fetchBase(repo, target.defaultBranch);
  if (typeof base !== "string") return stopped("preflight", { ...base, next: retryRead });
  try {
    const { command: check } = checkDetailsOf(repo, base);
    return { action: "preflight", ok: true, repo, repository: source.repository, base_branch: target.defaultBranch, base, check };
  } catch (error) {
    return stopped("preflight", { reason: "fetch-failed", next: retryRead, detail: String(error) });
  }
};

const keepWorktree = guide("ask", "残った branch・worktree と失敗箇所を示す。再開せず、削除や再作成は人が決める。");

const createWorktree = ({ repo, issue, restrictions, base: expected }: PrepareCall, { repository, baseBranch, branch, worktree }: Plan): string | Result => {
  const restart = (instruction: string) => guide("start", instruction, ["start", `https://github.com/${repository}/issues/${issue}`, "--repo", repo, ...(restrictions?.no_publish ? ["--no-publish"] : [])]);
  const inspectExisting = restart("同じ Issue の記録と branch を照合する。不一致や記録の欠落は削除せず人に示す。");
  const base = fetchBase(repo, baseBranch);
  if (typeof base !== "string") return prepareStop(issue, { ...base, next: retryRead });
  if (expected && base !== expected) return prepareStop(issue, { reason: "base-changed", next: restart("start から依頼先と検査条件を確認し直す。合わなければ /scoping に戻す。"), detail: `Expected ${expected}, found ${base}. Repeat start.` });
  if (git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo) !== null) {
    return prepareStop(issue, { reason: "branch-exists", next: inspectExisting, detail: `The branch ${branch} already exists in ${repo}.` });
  }
  if (existsSync(worktree)) return prepareStop(issue, { reason: "worktree-exists", next: inspectExisting, detail: `${worktree} already exists.` });
  const added = runShown("git", ["-C", repo, "worktree", "add", "-b", branch, worktree, base], repo);
  if (added.status === 0 && git(["rev-parse", "HEAD"], worktree) === base) return base;
  return prepareStop(issue, { reason: "worktree-failed", next: keepWorktree, detail: `git worktree add for ${branch} at ${worktree} ${exitOf(added)}.` });
};

export const prepare = (call: PrepareCall, expected?: { repository: string; issueDigest: string; verification: unknown }): Result => {
  sweepTempDirs();
  const plan = planOf(call);
  if ("ok" in plan) return plan;
  if (expected && (plan.repository !== expected.repository || plan.issueDigest !== expected.issueDigest)) return mismatch();
  const base = createWorktree(call, plan);
  if (typeof base !== "string") return base;
  const { issue } = call;
  const { repository, baseBranch, branch, worktree, issueDigest } = plan;
  const kept = `The worktree ${worktree} and the branch ${branch} are left in place.`;
  const submoduleFailure = fetchSubmodules(worktree);
  if (submoduleFailure !== null) return prepareStop(issue, { reason: "submodule-failed", next: keepWorktree, detail: `${submoduleFailure}. ${kept}` });
  const installFailure = installDependencies(worktree);
  if (installFailure !== null) return prepareStop(issue, { reason: "install-failed", next: keepWorktree, detail: `${installFailure}. ${kept}` });
  const gate = gateLocation(worktree);
  if (gate === null) return prepareStop(issue, { reason: "worktree-failed", next: keepWorktree, detail: `git could not locate the record directory of ${worktree}. ${kept}` });
  mkdirSync(gate.dir, { recursive: true });
  const launch: Launch = { ...call.restrictions, ...(plan.design && { design: plan.design, design_digest: fingerprint(plan.design), capture_required: true }), issue, repository, branch, base, base_branch: baseBranch, issue_digest: issueDigest };
  writeLaunch(join(gate.dir, LAUNCH_FILE), { ...launch, verification: expected?.verification });
  return { action: "prepare", ok: true, issue, branch, worktree, base, ...(launch.capture_required ? { capture_script: join(gate.dir, "capture.ts") } : {}) };
};

const recovery: Record<Recovery, (call: WorktreeCall) => Result | Promise<Result>> = {
  fresh: call => implement({ ...call, fresh: true }),
  review, repair, continue: continueWork, capture, published,
};

const USAGE = "usage: launch.ts start <issue> [--repo <path>] [--no-publish]\n" +
  "       launch.ts resume <worktree> [--agree <id> | --publish <id> | --verify <id> | --ready <id> | --run-id <id> | --inspect local|publication | --recover " +
  Object.keys(recovery).join("|") + "] [--capture] [--require-check] [--no-publish] [--allow-publish] [--description <words>] [--media-checked <id>] [--model <name>] [--effort <level>] [--provider claude|codex|agy]\n";

export const gateDirOf = (worktree: string): string | null => {
  const gate = gateAt(worktree);
  return gate !== null && statSync(gate.dir, { throwIfNoEntry: false })?.isDirectory() ? gate.dir : null;
};

const holderStopped = (action: string, call: WorktreeCall, { reason, detail, holder }: HolderStop): Result => {
  const extra = action === "run" ? runFields(call) : {};
  const next = reason === "busy" ? guide("retry", "別の launch.ts を止めず、終了を待ってから呼び直す。")
    : reason === "holder-write-failed" ? guide("retry", "記録先の権限を確認する。許可がある場合だけ sandbox 外で呼び直す。")
    : guide("ask", "残った process の停止や記録の削除は人が決める。");
  return stopped(action, { reason, detail, next }, holder === undefined ? extra : { ...extra, holder });
};

export const runLogged = async (call: WorktreeCall, gateDir: string): Promise<Result> => {
  const failed = (error: unknown) => stopped("run", { reason: "log-failed", detail: String(error) });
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
    const next = resumeWith(call.worktree, "今回の中断記録だけを照合する。", "--run-id", run_id);
    writeSync(2, `${JSON.stringify({ run_id, next })}\n`);
  };
  process.once("exit", onExit);
  const result = await runRounds(call, join(dir, "progress.jsonl")).finally(() => process.off("exit", onExit));
  try {
    writeFileSync(join(dir, "result.json"), `${JSON.stringify(result)}\n`, { flag: "wx" });
  } catch (error) {
    return { ...result, ...failed(error) };
  }
  return result;
};

const confirmation = (...values: unknown[]) => sha256(JSON.stringify(values));
const mismatch = () => stopped("resume", { reason: "confirmation-mismatch", detail: "The confirmed version no longer matches. Check the Issue, worktree and PR before resuming." });

const currentWorktree = (worktree: string) => {
  const prepared = preparedAt(worktree);
  if (!prepared || prepared.gate.root !== worktree || git(["branch", "--show-current"], worktree) !== prepared.launch.branch) return null;
  return prepared;
};

const start = ([input, ...options]: string[]): Result | null => {
  const flags = readFlags(options, ["--repo"], ["--no-publish"]);
  const match = /^(?:https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/|#)?([1-9]\d*)\/?$/.exec(input);
  if (!flags || !match || !Number.isSafeInteger(Number(match[2]))) return null;
  const issue = Number(match[2]);
  const base = preflight(flags["--repo"] ?? ".");
  if (!base.ok) return base;
  const repo = String(base.repo);
  const repository = String(base.repository);
  if (match[1] && match[1].toLowerCase() !== repository.toLowerCase()) {
    return stopped("start", { reason: "repository-mismatch", detail: `${input} does not belong to ${repository}.` });
  }
  const opened = openIssueOf(issue, repository, repo, "start");
  if ("reason" in opened) return stopped("start", opened);
  const { title, body, comments, url } = opened.found;
  if (!Array.isArray(comments)) return stopped("start", { reason: "issue-unreadable", detail: "Missing Issue comments." });
  try {
    designOf(String(body));
  } catch (error) {
    return stopped("start", { reason: "invalid-design", detail: String(error), next: guide("scoping", "必要媒体の design を確認する。") });
  }
  const worktree = worktreeOf(repo, issue);
  const existing = currentWorktree(worktree);
  if (existsSync(worktree) && (!existing || existing.launch.repository !== repository || existing.launch.issue !== issue)) return mismatch();
  const limits = "--no-publish" in flags ? ["--no-publish"] : [];
  const issueDigest = digestOf(opened.found);
  const state = confirmation(existing?.stored);
  const id = confirmation(base, issue, issueDigest, comments, state, limits);
  const instruction = [
    "題・本文・コメントと検証方法を照合する。調査仮説は実装担当だけに渡り、期待値には使わない。検証担当の初回入力は合意確認後の verification だけ。コメントだけの決定や未合意、矛盾、要求変更は根拠を示して /scoping へ戻す。",
    "担当分を公開前・公開後・マージ後に分ける。必須のローカル検査が check: null で準備も合意外なら /scoping へ戻す。ローカル検査が必須なら --require-check を追加。CI だけで検証する条件は check: null でも戻さない。",
    "画面変更か必要媒体があれば --capture を追加。",
    existing?.launch.no_publish && !limits.length && "公開禁止の解除を明示的に依頼された場合だけ --allow-publish を追加。",
    !existing && !descriptionOf(title) && "--description に小文字の英単語 2〜4 語をハイフンで結んで渡す。",
  ].filter(Boolean).join("");
  return {
    ...base, ...requirementsOf(String(body)), action: "start", verification: { body, base: existing?.launch.base ?? base.base }, confirmation: id, state_digest: state, worktree, issue, title, body, comments, url, issue_digest: issueDigest, existing: !!existing,
    no_publish: !!limits.length || !!existing?.launch.no_publish,
    ...(existing && { inspect: { local: ["resume", worktree, "--inspect", "local"], publication: ["resume", worktree, "--inspect", "publication"] } }),
    next: resumeWith(worktree, instruction, "--agree", id, ...limits),
  };
};

const verifyDraft = async (call: WorktreeCall, switchNow = false): Promise<Result> => {
  const { worktree } = call;
  const version = preparedAt(worktree)?.stored;
  const checked = await ready(call, !switchNow);
  if (checked.switched !== undefined) return checked;
  if (!checked.ok && checked.reason !== "checks-pending" && checked.reason !== "media-unverified") return checked;
  const flag = checked.ok ? "--ready" : "--verify";
  const media = checked.reason === "media-unverified" ? ["--media-checked", String(checked.confirmation)] : call.mediaChecked ? ["--media-checked", call.mediaChecked] : [];
  const instruction = checked.ok ? "公開後の担当分がすべて合格した場合だけ ready にする。未確認・不合格なら draft のまま人に示す。"
    : checked.reason === "checks-pending" ? "CI 完了後に再確認する。"
    : "ログイン済みの PR 画面で同じ commit の全媒体の表示・再生を照合する。一致した場合だけ再開する。";
  return { ...checked, next: resumeWith(worktree, instruction, flag, confirmation(flag, worktree, version, media[1]), ...media) };
};

const localReport = (summary: Record<string, unknown>, runId?: string) => {
  const publication = objectOf(summary.last_publication);
  const { worktree, branch, head, verdicts, recorded_runs, interrupted, unresolved, review_gaps } = summary;
  const lines = [
    `作業場所 ${worktree}（${branch}）`,
    `手元 ${head ?? "未確認"}`,
    publication ? `最終公開 ${publication.commit} ${publication.url}` : "公開記録なし",
    `各巡の判定 ${Array.isArray(verdicts) && verdicts.length ? verdicts.map(value => value ?? "未確認").join(" → ") : "未確認"}`,
    `レビュー対象の検査 ${summary.review_check ?? "未確認"}`,
  ];
  if (objectOf(summary.last_check)?.outcome === "failed") lines.push("直近のローカル検査は失敗");
  if (Array.isArray(recorded_runs)) {
    recorded_runs.forEach(({ provider, cost_usd, usage }, i) => lines.push(
      `実行 ${i + 1}（${provider}） ${typeof cost_usd === "number" ? cost_usd + " USD" : JSON.stringify(usage) ?? "未確認"}`,
    ));
  } else lines.push("実行別の費用・使用量は未確認");
  const total = typeof summary.review_output_tokens === "number" ? summary.review_output_tokens : null;
  if (Array.isArray(summary.usage_history) && summary.usage_history.length) {
    for (const { action, side, round, duration_ms, output_tokens, cost_usd } of summary.usage_history) {
      lines.push(`${action} ${side ?? ""}第${round}巡 ${duration_ms} ms、${output_tokens === null ? "出力未取得（集計対象外）" : output_tokens + " 出力トークン"}${cost_usd === null ? "" : "、" + cost_usd + " USD"}`);
    }
    lines.push(`初回レビュー以降の出力（取得分） ${total ?? "未確認"}`);
    const warning = warningOf(total);
    if (warning) lines.push(warning);
  }
  if (runId) lines.push(`中断分（${runId}） ${interrupted ? JSON.stringify(interrupted) : "未確認"}`);
  if (summary.no_publish) lines.push("公開禁止。未実施の確認と CI は未確認");
  if (Array.isArray(review_gaps) && review_gaps.length) lines.push(`レビュー未確認 ${JSON.stringify(review_gaps)}`);
  if (Array.isArray(unresolved) && unresolved.length) {
    lines.push(`手元の指摘 ${unresolved.length} 件。unresolved の範囲外の一致も含め、条件・影響・版ごとの観測・再現方法（テストやルールの全文と実行手順）を手元に残す。fails-on-both から原因や発生時期を推定しない。`);
  }
  return lines.join("\n");
};

const resume = async ([worktree, ...options]: string[]): Promise<Result | null> => {
  if (!worktree || !isAbsolute(worktree)) return null;
  const modes = ["--agree", "--publish", "--verify", "--ready", "--run-id", "--inspect", "--recover"];
  const childFlags = ["--provider", "--model", "--effort"];
  const flags = readFlags(options, [...modes, ...childFlags, "--description", "--media-checked"], [...LIMITS, "--allow-publish", "--capture"]);
  if (!flags) return null;
  const [mode, extra] = modes.filter(key => key in flags);
  if (extra) return null;
  if (mode === "--inspect" && !["local", "publication"].includes(flags[mode])) return null;
  if (mode === "--recover" && !Object.hasOwn(recovery, flags[mode])) return null;
  if (mode && !["--inspect", "--recover", "--run-id"].includes(mode) && !isDigest(flags[mode])) return null;
  if (mode && mode !== "--agree" && mode !== "--recover" && childFlags.some(key => key in flags)) return null;
  const provider = flags["--provider"];
  const effort = flags["--effort"];
  if (provider !== undefined && !isProvider(provider)) return null;
  if (effort !== undefined && !EFFORTS.includes(effort)) return null;
  if ("--description" in flags && !DESCRIPTION.test(flags["--description"])) return null;
  if (mode !== "--agree" && ["--allow-publish", "--description", "--capture"].some(key => key in flags)) return null;
  if ("--allow-publish" in flags && "--no-publish" in flags) return null;
  if (mode && mode !== "--agree" && LIMITS.some(key => key in flags)) return null;
  if ("--media-checked" in flags && ((mode !== "--verify" && mode !== "--ready") || !isDigest(flags["--media-checked"]))) return null;
  const restrictions = restrictionsOf(flags);
  const call: WorktreeCall = { worktree, provider, model: flags["--model"], effort, mediaChecked: flags["--media-checked"], restrictions };
  let agreement: Result | undefined;
  if (mode === "--agree") {
    const issue = /^implement-([1-9]\d*)$/.exec(basename(worktree))?.[1];
    if (!issue) return null;
    const limits = "--no-publish" in flags ? ["--no-publish"] : [];
    const plan = start([issue, "--repo", join(worktree, "../../.."), ...limits]);
    if (!plan?.ok) return plan;
    if (plan.worktree !== worktree || plan.confirmation !== flags[mode]) return mismatch();
    if (designOf(String(plan.body))) restrictions.capture_required = true;
    if (plan.existing) {
      agreement = plan;
    } else {
      if ("--allow-publish" in flags) return null;
      const made = prepare({
        repo: String(plan.repo), issue: Number(issue), base: String(plan.base), description: flags["--description"],
        restrictions,
      }, { repository: String(plan.repository), issueDigest: String(plan.issue_digest), verification: plan.verification });
      if (!made.ok) return made;
    }
  }
  const dir = gateDirOf(worktree);
  if (!dir) return mismatch();
  const advance = async (): Promise<Result> => {
    const prepared = currentWorktree(worktree);
    if (!prepared) return mismatch();
    if (mode === "--inspect") return publishable(call);
    if (mode === "--recover") {
      const result = await recovery[flags[mode] as Recovery](call);
      if (!result.ok) return result;
      return { ...result, next: resumeWith(worktree, "復旧結果を確認して同じ worktree で再開する。") };
    }
    if (mode === "--ready" || mode === "--verify") {
      if (flags[mode] !== confirmation(mode, worktree, prepared.stored, call.mediaChecked)) return mismatch();
      return verifyDraft(call, mode === "--ready");
    }
    if (mode === "--publish") {
      const draft = body(call);
      if (!draft.ok) return draft;
      if (flags[mode] !== confirmation(mode, worktree, prepared.stored, draft.body_digest)) return mismatch();
      const sent = publish({ ...call, bodyDigest: String(draft.body_digest) });
      if (!sent.ok) return sent;
      return { ...await verifyDraft(call), publication: sent };
    }
    const problem = reviewOrderProblem(prepared.stored);
    if (problem) return stopped("resume", problem);
    if (agreement) {
      if (agreement.state_digest !== confirmation(prepared.stored)) return mismatch();
      const agreed = agree(call, String(agreement.issue_digest), agreement.verification);
      if (!agreed.ok) return agreed;
    }
    const script = join(dir, "capture.ts");
    if (restrictions.capture_required || (prepared.launch.capture_required && !existsSync(script))) {
      const design = (agreement ? designOf(String(agreement.body)) : prepared.launch.design);
      const instruction = design
        ? "capture_script と同じディレクトリの design/ に合意した見本 PNG とノード JSON を置く。capture_script の export default async function ({ page, state, viewport, actions }) で指定状態を再現し描画を待つ。撮影・判定はランナーが行う。許可外通信、認証情報の記録、比較資料の公開は禁止。"
        : "capture_script に export default async function ({ browser, output }) { … } を書く。tack の Chromium で worktree のアプリを開き、合意した幅・操作・表示を確かめ、媒体を output 直下に保存する。サーバーは finally で止め、対象 repo に撮影用の依存・設定・媒体を足さない。";
      const next = resumeWith(worktree, instruction, ...childFlags.flatMap(key => key in flags ? [key, flags[key]] : []));
      return { action: "resume", ok: true, worktree, capture_script: script, next };
    }
    const { report: _, ...result } = await runLogged(call, dir);
    const summary = inspect(call);
    if (!summary.ok) return summary;
    if (!result.ok || result.verdict !== "accepted") return { ...result, summary };
    if (summary.no_publish) return { ...result, summary, next: guide("report", "手元で終了。未実施の確認と CI は未確認と伝える。") };
    if (summary.head && objectOf(summary.last_publication)?.commit === summary.head) return { ...await verifyDraft(call), summary };
    const draft = body(call);
    if (!draft.ok) return { ...draft, summary };
    const version = preparedAt(worktree)?.stored;
    const next = resumeWith(worktree, "公開依頼がある場合だけ進む。summary の最終巡の両レビューと実装の返答を読み、公開前の担当分を実行し、撮影時は last_capture.output を開く。body 全文で評価と根拠、修正と再検証、引き継ぎ、制約と検証不足を照合する。未採用の指摘・範囲外の一致・候補・起票結果の混入、不備や未確認があれば公開せず人に示す。", "--publish", confirmation("--publish", worktree, version, draft.body_digest));
    return { ...draft, summary, next };
  };
  return withLock("resume", call, dir, async () => {
    const local = mode === "--run-id" || flags["--inspect"] === "local";
    const result: Result = local ? { action: "inspect", ok: true } : await advance();
    const summary = objectOf(result.summary) ?? inspect({ ...call, runId: flags["--run-id"] });
    if (local && !summary.ok) return summary as Result;
    if (mode === "--inspect") result.next = guide("report", "確認結果を返して終了する。");
    if (mode === "--run-id") {
      result.next = resumeWith(worktree, "latest_reply を読み、中断分を完了分と分けて報告する。原因解消後だけ再開する。公開の成否が不明なら再送しない。");
    }
    return summary.ok ? { ...result, summary, local_report: localReport(summary, flags["--run-id"]) } : result;
  });
};

export const withLock = async (action: string, call: WorktreeCall, gateDir: string, execute: () => Result | Promise<Result>) => {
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

export async function execute(task: () => Promise<Result | null>, timed: boolean): Promise<number> {
  const handler = () => {
    endCommands();
    endAll();
    cleanupOnExit();
    process.exit(143);
  };
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(name, handler);
  const limit = 2 * 60 * 60 * 1000;
  const timer = timed ? setTimeout(handler, Math.min(limit, msFromEnv("LAUNCH_RUN_TIMEOUT_MS", limit))) : undefined;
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
    if (action === "start") return start(args);
    if (action === "resume") return resume(args);
    return null;
  }, action === "resume");
}
