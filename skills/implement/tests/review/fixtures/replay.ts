import {
  launchStorage,
  projectedReviews,
} from "../../../scripts/launch/state.ts";
import { restoreReviews } from "../../../scripts/review/decisions.ts";
import { recordProblem } from "../../../scripts/review/history.ts";

export function savedReviews(record: Record<string, unknown>) {
  return JSON.parse(
    JSON.stringify(launchStorage({ ...record, [projectedReviews]: true })),
  );
}
export function replayProblem(record: Record<string, unknown>) {
  const stored = savedReviews(record);
  restoreReviews(stored);
  return recordProblem(".", stored);
}
