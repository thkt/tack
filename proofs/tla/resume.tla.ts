import { decision } from "./rules.ts";

let inspected = false;
let failed = false;
let running = false;
let retried = false;
let command = false;
let agreed = false;
let required = false;
let current = false;
let isolated = false;
let result = "stop";

export function inspect(
  checkFailed: boolean,
  automatic: boolean,
  alreadyRetried: boolean,
  hasCommand: boolean,
  sameIssue: boolean,
  needsCheck: boolean,
  sameTree: boolean,
  checkedInIsolation: boolean,
) {
  if (inspected) return;
  inspected = true;
  failed = checkFailed;
  running = automatic;
  retried = alreadyRetried;
  command = hasCommand;
  agreed = sameIssue;
  required = needsCheck;
  current = sameTree;
  isolated = checkedInIsolation;
  result = decision(
    failed,
    running,
    retried,
    command,
    agreed,
    required,
    current,
    isolated,
  );
}

export const completion = () =>
  (result === "done") ===
  (!failed && isolated && agreed && (!required || current));
export const recheck = () =>
  (result === "integrate") ===
  (!failed && !isolated && running && current && command);
export const retry = () =>
  (result === "continue") === (failed && (!running || (!retried && command)));
