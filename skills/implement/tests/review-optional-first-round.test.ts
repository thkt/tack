import test from "node:test";
import assert from "node:assert/strict";
import { dependencyHistory } from "./_dependency.ts";
import { optional, required } from "./_evidence.ts";
import { convergenceStop } from "../scripts/review-history.ts";
test("a failed optional proof promoted after a new caller counts at its first round", () => {
  const { history, bad, good, add, fresh } = dependencyHistory();
  const a = add([fresh("1-self-1")], [optional]);
  const b = add(
    [{ ...a[0], check: bad }, fresh("2-self-1")],
    [optional, required],
  );
  assert.equal(convergenceStop(".", { reviews: history }, history[1]), null);
  add(
    [
      ...b.map((c) =>
        c.origin === "required"
          ? {
              ...c,
              check: good,
              recheck: {
                key: c.key,
                state: "fixed" as const,
                current: good.current,
                reason: "passes",
              },
            }
          : { ...c, check: bad },
      ),
      fresh("3-self-1"),
    ],
    [optional, required, required],
  );
  const stop = convergenceStop(".", { reviews: history }, history[2]);
  assert.ok(stop?.kind === "stop" && stop.reason === "not-settling");
  assert.ok(stop.detail.includes("round 1 (1-self-1)"));
});
