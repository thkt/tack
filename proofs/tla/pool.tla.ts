import { dispatch } from "./rules.ts";
let next = 0;
let active = 0;
let finished = 0;
let stopped = false;
let atStop = 0;
let released = false;
export function start() {
  if (dispatch(stopped, next, active)) {
    next++;
    active++;
  }
}
export function finish(blocked: boolean) {
  if (active > 0) {
    active--;
    finished++;
    if (blocked && !stopped) {
      stopped = true;
      atStop = next;
    }
  }
}
export function release() {
  if (active === 0 && (stopped || next === 3)) released = true;
}
export const bounded = () =>
  active <= 2 && next <= 3 && next === active + finished;
export const drained = () => !released || active === 0;
export const noRestart = () => !stopped || next === atStop;
