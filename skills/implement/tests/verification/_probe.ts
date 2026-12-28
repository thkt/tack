import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Fixture,
  sampleTest,
  type Script,
} from "../fixtures/_launch-fixture.ts";

import { response } from "./_workers.ts";
export const parallel = "verification-parallel.test.ts";
const serial = "verification.test.ts";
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
export const retentionDraft = (findings: object[]) => ({
  files: {
    [parallel]: sampleTest("retained"),
    [serial]: sampleTest("ordered"),
  },
  reply: response("v", { expected: "retain", findings }),
});
export const handoff = (routes: unknown, missing = false): Script => ({
  verify: [
    retentionDraft([concern]),
    {
      reply: response("v2", {
        expected: "10 is accepted",
        findings: [],
        changes: { [parallel]: { append: 'test("reason", () => {});\n' } },
      }),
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

export function supplyMeasurement(f: Fixture, source: string, ticket?: string) {
  writeFileSync(join(f.logs, "probe.json"), JSON.stringify({ source, ticket }));
}

export const limitProbe =
  'import {test,expect} from "bun:test"; import {limit} from "../value"; test("limit",()=>expect(limit).toBe(10));';
