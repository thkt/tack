import { IMPLEMENTED, type Script, sampleTest } from "./_launch-fixture.ts";

export const response = (session_id: string, result: object) => ({
  session_id,
  result: JSON.stringify(result),
});

export const accepted = (id: string) =>
  response(id, { expected: "10 is accepted", findings: [] });

export const parallel = "verification-parallel.test.ts";

export const serial = "verification.test.ts";

export const concern = {
  kind: "coverage",
  clause: "retain invalidation reasons",
  example: "late completion hides reason",
  reason: "inject loss after join and inspect reason",
  remaining: "measure both files",
  paths: [parallel, serial],
};

export const disposition = {
  id: 0,
  clause: concern.clause,
  input: "late completion",
  expected: "reason survives",
  evidence: "the base tests check the retained tree",
  resolution: "the tree assertion covers retention",
  checks: [
    {
      owner: "mapping",
      requires: "joined implementation",
      observation: "detect dropped reason",
    },
  ],
};

export const handoff = (routes: unknown, missing = false): Script => ({
  verify: [
    {
      files: {
        [parallel]: sampleTest("retained"),
        [serial]: sampleTest("ordered"),
      },
      reply: response("v", { expected: "retain", findings: [concern] }),
    },
    {
      files: {
        [parallel]: sampleTest("retained") + 'test("reason", () => {});\n',
      },
      reply: accepted("v2"),
    },
  ],
  compare: [
    {
      reply: response("c", {
        reason: "retention",
        assessments: routes,
        findings: missing ? [{ ...concern, paths: [parallel] }] : [],
      }),
    },
    {
      reply: response("c2", {
        reason: "reason now asserted",
        findings: [],
        assessments: [
          {
            ...disposition,
            checks: undefined,
            resolution: "the appended case checks the reason",
          },
        ],
      }),
    },
  ],
});

export const limitProbe =
  'import {test,expect} from "bun:test"; import {limit} from "../value"; test("limit",()=>expect(limit).toBe(10));';

export const limitScript = (
  ordinary: boolean,
  correct: boolean,
  variant = "",
): Script => {
  const implementation = (limit: number) => ({
    ...IMPLEMENTED,
    files: {
      "value.ts": "export const limit = " + limit + ";",
      ...((variant === "noisy" || variant === "lost") && {
        "noisy.test.ts":
          sampleTest("always") +
          'console.log("x".repeat(300000));' +
          (variant === "lost"
            ? 'if (!require("node:fs").existsSync(".git/implementation.patch")) test("lost",()=>{});'
            : ""),
      }),
      ...(variant === "npm" && { "package-lock.json": "{}" }),
    },
  });
  const script = handoff([
    {
      ...disposition,
      clause: "limit is ten",
      expected: "10",
      checks: [
        {
          owner: "mapping",
          requires: "new export",
          observation: "limit is ten",
        },
      ],
    },
  ]);
  script.verify![0].files = {
    "limit.test.ts": ordinary
      ? limitProbe.replace("../value", "./value")
      : sampleTest("loads") +
        (variant === "skip"
          ? 'test.skip("later",()=>{});'
          : variant === "timestamp"
            ? "console.log(Date.now());"
            : ""),
  };
  return {
    ...script,
    implement: [implementation(correct ? 10 : 9)],
    continue: [implementation(10)],
  };
};

export const limitSource = (correct: boolean) =>
  correct ? limitProbe.replace("toBe(10)", "toBe(9)") : limitProbe;

export const probeJudgment = (mode: string) => ({
  ...(mode === "stale" && { ticket: "previous version" }),
  verdict: "probe",
  evidence: mode === "unsupported" ? "" : "expected nine instead of ten",
  source:
    mode === "wrong" ? limitProbe.replace("toBe(10)", "toBe(8)") : limitProbe,
});
