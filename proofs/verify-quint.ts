import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  recordUsage,
  reviewTotalReader,
  usageOf,
} from "../skills/implement/scripts/usage.ts";

type Integer = { "#bigint": string };
type State = {
  event: {
    session: Integer;
    reading: Integer;
    review: boolean;
    restart: boolean;
  };
  reviewing: boolean;
  total: Integer;
};

const traces = 64;
const steps = 64;
const dir = mkdtempSync(join(tmpdir(), "tack-quint-"));
try {
  execFileSync(
    "node_modules/.bin/quint",
    [
      "run",
      "proofs/usage.qnt",
      "--backend=typescript",
      "--invariant=exact",
      "--seed=144",
      `--max-samples=${traces}`,
      `--n-traces=${traces}`,
      `--max-steps=${steps}`,
      `--out-itf=${join(dir, "{seq}.json")}`,
      "--verbosity=1",
    ],
    { stdio: "inherit" },
  );
  for (let trace = 0; trace < traces; trace++) {
    const { states }: { states: State[] } = JSON.parse(
      readFileSync(join(dir, `${trace}.json`), "utf8"),
    );
    assert.equal(states.length, steps + 1);
    const root = join(dir, String(trace));
    mkdirSync(root);
    let read = reviewTotalReader();
    for (const [index, { event, reviewing, total }] of states.entries()) {
      if (index === 0) continue;
      if (event.restart) read = reviewTotalReader();
      recordUsage(
        root,
        { action: event.review ? "review" : "implement", round: index },
        "codex",
        {
          session_id: event.session["#bigint"],
          output_tokens: Number(event.reading["#bigint"]),
          duration_ms: 1,
          cost_usd: null,
        },
      );
      const expected = reviewing ? Number(total["#bigint"]) : null;
      const where = `seed 144, trace ${trace}, step ${index}`;
      assert.equal(read(root), expected, `reviewTotalReader: ${where}`);
      assert.equal(
        usageOf(root).review_output_tokens,
        expected,
        `usageOf: ${where}`,
      );
    }
  }
  console.log(
    `usage: ${traces} Quint traces × ${steps} steps agree with both readers`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
