import type { Launch } from "./launch-state.ts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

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
type Worker = "implement" | "draft" | "correction" | "comparison" | "recheck";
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
  const text = outside.trimStart(),
    marker = "preflight:";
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
      comparison: "assess-base-tests",
      correction: "correct-base-tests",
      recheck: "assess-corrected-tests",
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
  return (
    checkPlan(role, launch) +
    (role === "implement"
      ? "Run targeted tests for the changed behavior and agreed fault controls. "
      : "Run the independent tests on the base and preserve explicitly agreed base measurements. ") +
    (recovery.kind === "recheck"
      ? `Recheck the previously blocked ${recovery.condition} prerequisite first if still required. `
      : "") +
    `Check prerequisites once in the worker shell before edits or targeted checks. Never embed these probes, launcher paths or machine-specific dependencies in submitted code or tests. In the exact shell, cwd and environment used for each, run ${tackCommand(import.meta.filename)} with one of these argument lists per prerequisite:
executable NAME | version BUN_VERSION | bun-lint | bun-check | baseline GIT_REV | cache DIRECTORY.
Use version with the pinned runtime version or full revision for Bun checks (resolve distribution aliases from project evidence). Check native Bun features separately. For other tools verify required versions and features directly. Only probe a required comparison ref already authorized here, never fetch history or consult other work. For Bun installs probe BUN_INSTALL_CACHE_DIR when set, not the home default. Probe the actual cache directory, or its nearest existing parent when the tool creates it. Use the supplied absolute runtime for Tack commands only. Repeat after environment changes. Do not change shared settings or reveal paths, secrets or environment output.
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
      return (
        !!value && !!output("sh", ["-c", 'command -v "$1"', "probe", value])
      );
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
      const revision = output("bun", ["--revision"]);
      return (
        !!value && (revision === value || revision.split("+")[0] === value)
      );
    }
    case "bun-lint":
    case "bun-check": {
      const command = kind.slice(4);
      const binary = output("bun", ["-e", "console.log(process.execPath)"]);
      return (
        binary.startsWith("/") &&
        stripVTControlCharacters(
          output(binary, [command, "--no-script", "--help"], "/"),
        ).startsWith("Usage: bun " + command + " ")
      );
    }
    default:
      return false;
  }
}

if (import.meta.main) {
  const [, , kind, value] = process.argv;
  if (!available(kind, value)) {
    console.log(conditionOf(kind) ?? "feature");
    process.exitCode = 1;
  }
}
