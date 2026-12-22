import { evidenceSeal } from "../scripts/evidence.ts";
import { finding, missing, failed } from "./_evidence.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  targetOf,
  decisionHistory,
  decisionTarget,
} from "../scripts/decisions.ts";
import { sha256 } from "../scripts/launch-state.ts";
import { recheckOf } from "../scripts/rechecks.ts";
import { recordProblem } from "../scripts/review-history.ts";
for (const scoped of [true, false])
  test(
    "a persistent match cannot be recorded as fixed, scoped=" + scoped,
    async () => {
      const key = "1-self-1";
      const f = {
        ...finding,
        quote: "",
        proof: {
          kind: "ast-grep",
          path: "",
          content: "",
          rule: "id: read\nlanguage: TypeScript\nrule:\n  pattern: read(null)",
        },
      };
      const current = {
        ...failed,
        matches: [
          { file: "queue.ts", line: 1, end_line: 1, text: "read(null)" },
        ],
      };
      const t = scoped
        ? {
            treatment: "in-scope" as const,
            quote_valid: false,
            current,
            base: current,
            in_scope: current.matches,
            out_of_scope: [],
          }
        : {
            treatment: "proven" as const,
            quote_valid: false,
            current,
            base: { verdict: "passes" as const, output: "ok", matches: [] },
          };
      const assessment = {
        priority: "pending" as const,
        confirmed: current.matches,
        missing: ["implementation impact", "applicable obligation"],
        question:
          "Does the matched syntax violate the agreement for " +
          f.condition +
          "?",
        identity: null,
        facts: { root: ".", tree: "HEAD", base: "HEAD", check: t },
        specification: "",
      };
      const a = { ...assessment, seal: evidenceSeal(f, t, assessment) };
      const p = targetOf(key, "self", f, t, a);
      const r = {
        ...missing,
        verdict: "rejected",
        self: { findings: [f], treatments: [t] },
        evidence: [{ key, ...a }],
        pending: [p],
      };
      const target = decisionTarget(".", {}, r),
        judgment = "require",
        reason = "forbidden";
      const first = {
        ...r,
        decisions: [
          {
            target,
            key,
            judgment,
            reason,
            seal: sha256(JSON.stringify([target, key, judgment, reason])),
          },
        ],
      };
      assert.equal(recordProblem(".", { reviews: [first] }), null);
      const empty = { findings: [], treatments: [], previous: [] };
      const check = await recheckOf(p, current, async () => ({
        scope: new Map([["queue.ts", current.matches]]),
      }));
      assert.equal(check.state, "open");
      const second = {
        round: 2,
        issue_digest: "d",
        verdict: "accepted",
        tree: "new",
        required: [],
        self: empty,
        independent: empty,
        rechecks: [{ ...check, state: "fixed" }],
      };
      if (scoped) {
        const fixed = await recheckOf(p, current, async () => ({
          scope: new Map(),
        }));
        const valid = { ...second, rechecks: [fixed] };
        assert.equal(fixed.state, "fixed");
        assert.equal(
          recordProblem(".", {
            reviews: [first, { ...valid, ...decisionHistory([first], valid) }],
          }),
          null,
        );
      }
      assert.equal(
        recordProblem(".", {
          reviews: [first, { ...second, ...decisionHistory([first], second) }],
        })?.reason,
        "review-inconsistent",
      );
    },
  );
