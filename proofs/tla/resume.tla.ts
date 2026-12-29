import { decision, timeoutRetry } from "./rules.ts";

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
let recovery = "stop";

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
  recovery = timeoutRetry(current, command, agreed);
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
  (!failed && isolated && agreed && (current || (!required && !command)));
export const recheck = () =>
  (result === "finalize") ===
  (!failed && agreed && running && command && (!isolated || !current));
export const retry = () =>
  (result === "continue") === (failed && (!running || (!retried && command)));
export const retryNeverCommitsUnchecked = () =>
  recovery === "stop" ||
  (recovery === "finalize" && agreed && current && command);
