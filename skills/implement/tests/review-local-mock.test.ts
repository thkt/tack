import assert from "node:assert/strict";
import test from "node:test";
import { assess, finding, failed } from "./_evidence.ts";

test("a proof-local replacement is not a measurement of the reviewed implementation", () => {
  for (const replacement of [
    "const read = () => 1;",
    "function read() { return 1; }",
    "let read = fake;",
  ]) {
    const content =
      replacement + ' test("mock", () => expect(read(null)).toBe(2));';
    const current = {
      ...failed,
      failures: [
        {
          line: 1,
          column: content.indexOf("toBe") + 1,
          message: "expect(received).toBe(expected)\n\n" + failed.output,
        },
      ],
    };
    const item = {
      quote: "read(null) => 2",
      proof: { ...finding.proof, content },
    };
    assert.equal(assess(item, current, current).priority, "pending");
    assert.equal(
      assess(item, current, { verdict: "passes", output: "" }).priority,
      "pending",
    );
  }
});

test("a nested local function can shadow a real import", () => {
  const content =
    'import { read } from "./queue"; test("mock", () => { const read = () => 1; expect(read(null)).toBe(2); });';
  const current = {
    ...failed,
    failures: [
      {
        line: 1,
        column: content.indexOf("toBe") + 1,
        message: "expect(received).toBe(expected)\n\n" + failed.output,
      },
    ],
  };
  assert.equal(
    assess(
      { quote: "read(null) => 2", proof: { ...finding.proof, content } },
      current,
      current,
    ).priority,
    "pending",
  );
});

test("a same-named import from another module is not an observation of queue.ts", () => {
  const content =
    'import { read } from "./fake"; test("mock", () => expect(read(null)).toBe(2));';
  const current = {
    ...failed,
    failures: [
      {
        line: 1,
        column: content.indexOf("toBe") + 1,
        message: "expect(received).toBe(expected)\n\n" + failed.output,
      },
    ],
  };
  const item = {
    quote: "read(null) => 2",
    proof: { ...finding.proof, content },
  };
  assert.equal(assess(item, current, current).priority, "pending");
});
