import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const scripts = join(import.meta.dirname, "../scripts");
const markdown = readFileSync(join(import.meta.dirname, "../references/launch-stops.md"), "utf8");

test("each launch stop has one entry in the handling table", () => {
  const reasons = new Set<string>();
  for (const file of [...readdirSync(scripts).filter((name) => name.endsWith(".ts")), "../../_lib/issue.ts"]) {
    const source = readFileSync(join(scripts, file), "utf8");
    const sites = /(?:reason:\s*|\b(?:stop|commandFailure)\(\s*|\b(?:prepareStop|stopped)\([^,]+,\s*)"([a-z-]+)"\s*,/g;
    for (const [, reason] of source.matchAll(sites)) reasons.add(reason);
    if (file === "holders.ts") {
      for (const [, kind] of source.matchAll(/kind:\s*"([a-z-]+)"/g)) reasons.add(kind);
    }
  }
  const entries = markdown.split("\n").filter((row) => row.startsWith("|"))
    .flatMap((row) => [...row.split("|")[1].matchAll(/`([^`]+)`/g)].map(([, name]) => name));
  assert.deepEqual(entries.sort(), [...reasons].sort());
});

test("not-done from ready goes to the human without calling run", () => {
  const row = markdown.split("\n").find((line) => line.startsWith("| `not-done` |"));
  assert.ok(row?.includes("`ready` が返した場合も、人に示し、`run` を呼ばない"));
});
