import {
  assessment as assessReport,
  application,
  finding,
  failed,
  waived,
} from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("a waiver for one in-scope match does not waive a different in-scope match", () => {
  const a = { file: "queue.ts", text: "read(null)", line: 1, end_line: 1 };
  const b = { ...a, file: "other.ts" };
  const result = { ...failed, matches: [a, b] };
  const item = {
    ...finding,
    quote: "",
    proof: {
      kind: "ast-grep",
      path: "",
      content: "",
      rule: "id: read\nlanguage: TypeScript\nrule:\n  pattern: read(null)",
    },
  };
  const common = { quote_valid: false, current: result, base: result };
  const assess = (x: typeof a, y: typeof a) =>
    assessReport(item, {
      ...common,
      treatment: "in-scope",
      in_scope: [x],
      out_of_scope: [y],
    });
  const history = waived(assess(a, b));
  assert.ok(
    application(history, assess(a, b), true, "unchanged trigger and impact")
      .inherited,
  );
  assert.equal(
    application(
      history,
      assess(b, a),
      false,
      "different target or new observation",
    ).inherited,
    undefined,
  );
  const unknown = assessReport(item, {
    ...common,
    treatment: "scope-unrunnable",
    scope_reason: "timeout",
  });
  assert.equal(
    application(history, unknown, false, "different target or new observation")
      .inherited,
    undefined,
  );
  assert.equal(
    application(
      waived(unknown),
      unknown,
      false,
      "different target or new observation",
    ).inherited,
    undefined,
  );
});
