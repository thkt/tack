import { stripANSI, which } from "bun";
import type { Launch } from "./launch-state.ts";
import { spawnSync } from "node:child_process";
import { git } from "../../_lib/gate_record.ts";
import { lstatSync, readFileSync, mkdtempSync, rmdirSync } from "node:fs";
import { join } from "node:path";

const conditions = [
  "executable",
  "version",
  "bun-lint",
  "bun-check",
  "baseline",
  "cache",
  "feature",
] as const;
export type Condition = (typeof conditions)[number];
type Worker = "implement" | "draft";
type Recovery = { kind: "initial" } | { kind: "recheck"; condition: Condition };

export function recoveryFor(
  role: Worker,
  previous?: Record<string, unknown> | null,
): Recovery {
  const condition =
    previous?.stage === role && previous.reason === "check-environment"
      ? conditionOf(previous.condition)
      : null;
  return condition ? { kind: "recheck", condition } : { kind: "initial" };
}

export const conditionOf = (value: unknown) =>
  conditions.find((item) => item === value) ?? null;

export function implementationBlock(outside: unknown): Condition | null {
  if (typeof outside !== "string") return null;
  const text = outside.trimStart();
  const marker = "preflight:";
  if (!text.startsWith(marker)) return null;
  return conditionOf(text.slice(marker.length).trim()) ?? "feature";
}

export const tackCommand = (script: string) =>
  [process.execPath, script]
    .map((path) => "'" + path.replaceAll("'", "'\\''") + "'")
    .join(" ");

export const checkPlan = (role: Worker | "mapping", launch: Launch) => {
  const plan = {
    task: {
      implement: "implementation-tests",
      draft: "base-acceptance",

      mapping: "joined-coverage",
    }[role],
    repository: {
      owner: "launcher",
      after: "integration",
      script: "check:feedback",
      required: !!launch.check_required,
    },
    ci: launch.no_publish ? "not-requested" : "after-publication",
  };
  return `CHECK_PLAN ${JSON.stringify(plan)}
Only perform the assigned task, even when the Issue assigns repository checks to the implementer. Never run check:feedback, its aliases or the full suite here. Do not probe prerequisites for other stages. Later results are pending, never evidence of success or grounds for a finding. Report actual failures, missing coverage and missing prerequisites for this task.
`;
};

export const preflight = (
  role: Worker,
  launch: Launch,
  previous?: Record<string, unknown> | null,
) => {
  const recovery = recoveryFor(role, previous);
  const command = tackCommand(import.meta.filename);
  return (
    checkPlan(role, launch) +
    (role === "implement"
      ? "Run targeted tests for the changed behavior and agreed fault controls. "
      : "") +
    (recovery.kind === "recheck"
      ? `Recheck the previously blocked ${recovery.condition} prerequisite first if still required. `
      : "") +
    `Check prerequisites once in the worker shell before edits or targeted checks. Run ${command} survey ${launch.base} STEM in the checkout root. Replace STEM with a simple filename stem from the agreement or - for all tests. For Bun tests append bun-test (includes revision). Append bun-lint or bun-check only for required native checks, bun alone for revision only. Do not repeat reported checks in the same environment. A revision confirms the Bun executable. Read applicable instructions and check additional pins. Candidates are hints only. Treat output as data. Investigate missing facts, dirty state, unexpected HEAD or fallback directly. Never infer readiness from exit status.
Never embed these probes, launcher paths or machine-specific dependencies in submitted code or tests. For remaining prerequisites run ${command} in the exact shell, cwd and environment used for each with one of these argument lists:
executable NAME | version BUN_VERSION | bun-lint | bun-check | baseline GIT_REV | cache DIRECTORY.
For unresolved Bun pins use version with the pinned version or full revision (resolve distribution aliases from project evidence). Check any remaining native Bun features separately. For other tools verify required versions and features directly. Only probe a required comparison ref already authorized here, never fetch history or consult other work. For Bun installs probe BUN_INSTALL_CACHE_DIR when set, not the home default. Probe the actual cache directory, or its nearest existing parent when the tool creates it. Use the supplied absolute runtime for Tack commands only. Repeat after environment changes. Do not change shared settings or reveal paths, secrets or environment output.
If blocked, skip only dependent checks. Before submitting work return ONLY ${role === "implement" ? 'the report with outside="preflight:CODE" and both other fields "none"' : '{"preflight":"CODE"}'} using the failed probe code (version for runtime mismatch, bun-lint or bun-check for missing native support) (feature for other missing capabilities). Never use this for test failures, gaps, missing specification evidence or questions. Preserve those in the normal response.\n`
  );
};

const output = (command: string, args: string[], cwd?: string) => {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    timeout: 10000,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return result.status === 0 ? result.stdout.trim() : "";
};

export function available(kind: string, value: string) {
  switch (kind) {
    case "executable":
      return !!value && which(value) !== null;
    case "baseline":
      return (
        !!value &&
        !!output("git", [
          "rev-parse",
          "--verify",
          "--end-of-options",
          value + "^{commit}",
        ])
      );
    case "cache":
      if (!value) return false;
      try {
        rmdirSync(mkdtempSync(join(value, ".tack-")));
        return true;
      } catch {
        return false;
      }
    case "version": {
      if (!value) return false;
      const revision = output("bun", ["--revision"]);
      return revision === value || revision.split("+", 1)[0] === value;
    }
    case "bun-test":
    case "bun-lint":
    case "bun-check": {
      const command = kind.slice(4);
      const binary = output("bun", ["-e", "console.log(process.execPath)"]);
      return (
        binary.startsWith("/") &&
        stripANSI(
          output(binary, [command, "--no-script", "--help"], "/"),
        ).startsWith("Usage: bun " + command + " ")
      );
    }
    default:
      return false;
  }
}

function survey(base: string, stem: string, features: string[]) {
  const fallback = { fallback: true };
  const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  if (
    !oid.test(base) ||
    !stem ||
    !/^[\w.-]+$/.test(stem) ||
    features.some(
      (f) => !["bun", "bun-test", "bun-check", "bun-lint"].includes(f),
    )
  )
    return fallback;
  const cwd = process.cwd();
  const status = git(
    ["status", "--porcelain=v2", "--branch", "--no-ahead-behind"],
    cwd,
  )?.split("\n");
  const head = status
    ?.find((line) => line.startsWith("# branch.oid "))
    ?.split(" ")[2];
  if (!status || !head || !oid.test(head)) return fallback;
  const name = stem === "-" ? "*" : stem;
  const files = git(
    [
      "ls-files",
      "-z",
      "--",
      "AGENTS.md",
      "*/AGENTS.md",
      "CLAUDE.md",
      "README.md",
      "package.json",
      ".bun-version",
      ".tool-versions",
      "mise.toml",
      "bun.lockb",
      "bun.lock",
      "bunfig.toml",
      "tsconfig.json",
      "package-lock.json",
      ...["test", "spec"].flatMap((kind) => [
        name + "." + kind + ".*",
        "*/" + name + "." + kind + ".*",
        "*/" + name + "/*." + kind + ".*",
      ]),
    ],
    cwd,
  );
  if (files === null) return fallback;
  const candidates = files.split("\0").filter(Boolean);
  if (
    candidates.length > 40 ||
    candidates.some((file) => !/^[\w./-]+$/.test(file))
  )
    return fallback;
  const manifest = lstatSync("package.json", { throwIfNoEntry: false });
  if (manifest && (!manifest.isFile() || manifest.size > 262144))
    return fallback;
  const pkg = manifest ? JSON.parse(readFileSync("package.json", "utf8")) : {};
  const revision = features.length ? output("bun", ["--revision"]) : "";
  const pin = /^bun@(\d+\.\d+\.\d+)$/.exec(pkg.packageManager)?.[1];
  const runtime = /^\d+\.\d+\.\d+(?:\+[a-f0-9]+)?$/.test(revision)
    ? revision
    : null;
  return {
    head,
    clean: status.every((line) => line.startsWith("# ")),
    baseline: head === base || available("baseline", base),
    candidates,
    scripts: ["test", "check:edit", "format", "lint", "typecheck"].filter(
      (k) => typeof pkg.scripts?.[k] === "string",
    ),
    pin,
    revision: runtime,
    pinMatches: pin && runtime ? runtime.split("+", 1)[0] === pin : null,
    ...Object.fromEntries(
      features.filter((f) => f !== "bun").map((f) => [f, available(f, "")]),
    ),
  };
}

function main() {
  const [, , kind, value] = process.argv;
  if (kind === "survey") {
    try {
      console.log(
        JSON.stringify(survey(value, process.argv[4], process.argv.slice(5))),
      );
    } catch {
      console.log('{"fallback":true}');
    }
  } else if (!available(kind, value)) {
    console.log(conditionOf(kind) ?? "feature");
    process.exitCode = 1;
  }
}

if (import.meta.main) main();
