import { charge } from "./rules.ts";
let calls = 0;
let saved = 0;
let billed = 0;
let attempts = 0;
let reused = false;
export function call() {
  if (attempts < 2 && calls < 2) calls++;
}
export function finish(interrupted: boolean) {
  if (attempts < 2) {
    const reported = calls + (reused ? 1 : 0);
    billed += charge(reused || interrupted, reported, calls);
    saved += calls;
    reused = interrupted;
    attempts++;
    calls = 0;
  }
}
export const exact = () => saved === billed;
