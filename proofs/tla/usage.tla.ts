import { increment } from "./rules.ts";

// Two interleaved cumulative streams. Replaying a reading after restart costs zero.
let first = 0;
let second = 0;
let billed = 0;

export function record(other: boolean, high: boolean, reset: boolean) {
  const value = reset ? 0 : high ? 2 : 1;
  const previous = other ? second : first;
  billed += increment(previous, value);
  if (value > previous) {
    if (other) second = value;
    else first = value;
  }
}

export const exact = () => billed === first + second;
