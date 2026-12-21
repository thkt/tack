import { stepStop } from "./rules.ts";

// Only equality with the previous action matters, so two labels cover both cases.
let count = 0;
let last = false;
let stopped = false;
let repeated = false;

export function advance(action: boolean) {
  if (stopped) return;
  if (stepStop(count, count > 0 && last === action) !== null) {
    stopped = true;
  } else {
    repeated = count > 0 && last === action;
    last = action;
    count += 1;
  }
}

export const bounded = () => count <= 20;
export const progress = () => !repeated;
