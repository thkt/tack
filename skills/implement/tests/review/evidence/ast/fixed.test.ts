import { finding, failed } from "../../fixtures/evidence.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { targetOf } from "../../../../scripts/review/decisions.ts";
import { recheckOf } from "../../../../scripts/review/rechecks.ts";
for (const scoped of [true, false])
  test("a persistent match remains open, scoped=" + scoped, async () => {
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
      matches: [{ file: "queue.ts", line: 1, end_line: 1, text: "read(null)" }],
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
    const p = targetOf(key, "self", f, t, assessment);
    const check = await recheckOf(p, current, async () => ({
      scope: new Map([["queue.ts", current.matches]]),
    }));
    assert.equal(check.state, "open");
    if (scoped) {
      const fixed = await recheckOf(p, current, async () => ({
        scope: new Map(),
      }));
      assert.equal(fixed.state, "fixed");
    }
  });
