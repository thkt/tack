import { decision } from "./rules.ts";

let inspected = false;
let failed = false;
let running = false;
let retried = false;
let command = false;
let agreed = false;
let required = false;
let current = false;
let result = "stop";

export function inspect(checkFailed: boolean, automatic: boolean, alreadyRetried: boolean,
  hasCommand: boolean, sameIssue: boolean, needsCheck: boolean, sameTree: boolean) {
  if (inspected) return;
  inspected = true;
  failed = checkFailed;
  running = automatic;
  retried = alreadyRetried;
  command = hasCommand;
  agreed = sameIssue;
  required = needsCheck;
  current = sameTree;
  result = decision(failed, running, retried, command, agreed, required, current);
}

export const completion = () => (result === "done") === (!failed && agreed && !(required && !current));
export const retry = () => (result === "continue") === (failed && (!running || (!retried && command)));
