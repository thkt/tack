import { replayProblem } from "./fixtures/replay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { project, tracked, sealPanel } from "../../scripts/review/decisions.ts";
import { tokenFor } from "../../scripts/review/evidence.ts";
import { finding, missing, required, optional } from "./fixtures/evidence.ts";
import { answer } from "./fixtures/panel.ts";
import { convergenceStop } from "../../scripts/review/history.ts";
import { recheckOf } from "../../scripts/review/rechecks.ts";
for (const relapse of [true, false])
  test(
    "a watched failure counts only when first required, relapse=" + relapse,
    async () => {
      const pass = { verdict: "passes" as const, output: "ok" },
        bad = missing.self.treatments[0],
        good = { ...bad, current: pass, treatment: "not-shown" as const };
      interface Round extends Record<string, unknown> {
        required: { key: string }[];
      }
      const reviews: Round[] = [];
      for (let round = 1; round <= 3; round++) {
        const prior = reviews.at(-1);
        const cases: import("../../scripts/review/evidence.ts").Report[] =
          await Promise.all(
            tracked(prior ?? null, "d").map(async (item) => {
              const check = item.key === "1-self-1" && round === 3 ? bad : good;
              const prev = prior?.required.find((x) => x.key === item.key);
              return {
                ...item,
                check,
                ...(prev
                  ? {
                      recheck: await recheckOf(prev, pass, async () => ({
                        failed: "unused",
                      })),
                    }
                  : {}),
              };
            }),
          );
        const fresh = (
          round === 1 ? [relapse ? bad : good, bad] : round === 2 ? [bad] : []
        ).map((check, i) => ({
          key: round + "-self-" + (i + 1),
          origin: "new" as const,
          side: "self" as const,
          finding: { ...finding, condition: "case" + round + i },
          check,
        }));
        cases.push(...fresh);
        const source = {
          round,
          tree: "t" + round,
          issue_digest: "d",
          self: {
            findings: fresh.map((x) => x.finding),
            treatments: fresh.map((x) => x.check),
          },
          independent: missing.independent,
        };
        const votes = cases.map((c) =>
          answer(
            { ...c, token: tokenFor("d", "initial", c) },
            c.check === good ? optional : required,
          ),
        );
        const panel = {
          context: "d",
          lines: [finding.quote],
          scope: {},
          stages: [
            {
              phase: "initial" as const,
              cases,
              votes: { self: votes, independent: votes },
            },
          ],
        };
        const r = { ...source, panel, ...project(panel, reviews, source) };
        reviews.push({ ...r, panel_seal: sealPanel(".", {}, r) });
        assert.equal(replayProblem({ reviews }), null);
      }
      const stop = convergenceStop(".", { reviews });
      if (relapse) assert.equal(stop, null);
      else
        assert.ok(
          stop?.kind === "stop" &&
            stop.reason === "not-settling" &&
            stop.detail.includes("round 3 (1-self-1)"),
        );
    },
  );
