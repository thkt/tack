import { verificationRun } from "./_verification.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assessments, draft as verificationDraft } from "./_replies.ts";
import {
  prepareVerification,
  replayFixture,
  fixture,
  launchRecord,
  sampleTest,
  type Turn,
} from "../fixtures/_launch-fixture.ts";

export const question = {
  kind: "question",
  clause: "V1",
  example: "save or reject seven",
  reason: "ambiguous",
  remaining: "resolve",
};
export const gap = { ...question, kind: "coverage", paths: ["extra.test.ts"] };
export const original = { "known.test.ts": sampleTest("known") };
export const extra = { "extra.test.ts": sampleTest("extra") };
export const draft = verificationDraft("v", "known");
export const comparison = {
  session_id: "c",
  result: JSON.stringify({ reason: "gap", findings: [question, gap] }),
};
export const correction = verificationDraft("v2", "fixed", [], {
  "extra.test.ts": { append: extra["extra.test.ts"] },
});
export const recheck = {
  session_id: "c2",
  result: JSON.stringify({
    reason: "resolved",
    findings: [],
    assessments: assessments(2),
  }),
};

const readyFixture = replayFixture(() => prepareVerification(fixture()));

export function setup(verifyTurns: Turn[], compareTurns: Turn[]) {
  const f = readyFixture();
  const {
    worktree: root,
    roles: allRoles,
    resume,
  } = verificationRun(f, {
    verify: verifyTurns,
    compare: compareTurns,
  });
  const roles = () => allRoles().filter((role) => role !== "implement");
  const record = () =>
    launchRecord(root).verification as {
      stop: unknown;
      history: { attempts: unknown[] };
    };
  const checkTree = (joined: boolean) => {
    assert.equal(allRoles().filter((role) => role === "implement").length, 1);
    assert.equal(
      readFileSync(join(root, "CHANGE.md"), "utf8"),
      "implement 0\n",
    );
    for (const [path, source] of Object.entries({ ...original, ...extra })) {
      if (joined) assert.equal(readFileSync(join(root, path), "utf8"), source);
      else assert.ok(!existsSync(join(root, path)));
    }
    assert.ok(!existsSync(join(root, "abandoned.test.ts")));
  };
  return { f, root, roles, start: resume, resume, record, checkTree };
}

export function stageScenario(stage: "correction" | "recheck") {
  const correcting = stage === "correction";
  const before = correcting
    ? ["verify", "compare"]
    : ["verify", "compare", "verify"];
  const role = correcting ? "verify" : "compare";
  const scenario = (turns: Turn[]) =>
    setup(
      [
        { files: original, reply: draft },
        ...(correcting ? turns : []),
        { reply: correction },
      ],
      [{ reply: comparison }, ...(correcting ? [] : turns), { reply: recheck }],
    );
  return { correcting, before, role, scenario };
}
