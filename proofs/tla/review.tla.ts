import { canAccept, canJoin, canReuse } from "./rules.ts";

// One accepted snapshot. A second agreement can restore the text but never the generation.
let issueA = true;
let generation = true;
let tree = true;
let script = true;
let media = true;
let archive = true;
let validSession = true;
let covered = true;
let executed = true;
let passed = true;
let confirmed = true;
let defect = false;
let unresolved = false;
let stale = false;

export function agree() {
  issueA = !issueA;
  generation = false;
}

export function change(code: boolean) {
  if (code) tree = false;
  else script = false;
}

export function lose(receipt: boolean) {
  if (receipt) archive = false;
  else media = false;
}

export function collide() {
  validSession = false;
}

export function dispute() {
  unresolved = true;
}

export function weaken(skip: boolean, remove: boolean) {
  if (skip) executed = false;
  else if (remove) covered = false;
  else passed = false;
}

export function invalidate(found: boolean) {
  if (found) defect = true;
  else confirmed = false;
}

export function resume() {
  if (
    validSession &&
    archive &&
    canJoin(generation, covered, executed, passed, confirmed, defect) &&
    canReuse(tree, script, issueA, media) &&
    canAccept(false, unresolved, false, false)
  ) {
    stale =
      !issueA ||
      !generation ||
      !tree ||
      !script ||
      !media ||
      !archive ||
      !validSession ||
      !covered ||
      !executed ||
      !passed ||
      !confirmed ||
      defect ||
      unresolved;
  }
}

export const current = () => !stale;
