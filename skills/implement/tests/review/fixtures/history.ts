import assert from "node:assert/strict";

export function historyRows(prompt: string, group: "earlier" | "rechecked") {
  const heading =
    group === "earlier"
      ? "An earlier review round reported"
      : "launch.ts ran the proofs";
  const blocks = prompt.split("\n\n");
  const start = blocks.findIndex((block) => block.startsWith(heading));
  if (start < 0) return [];
  const rows = blocks[start + 1];
  assert.ok(rows, heading);
  return rows
    .split("\n")
    .map((line): Record<string, unknown> => JSON.parse(line));
}
