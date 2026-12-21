// Retry limits apply to recorded responses. An interrupted request without a result can restart.
let local = false;
let required = false;
let savedLocal = false;
let savedCheck = false;
let pending = false;
let consumed = false;
let replies = 0;
let lost = false;

export function resume(
  noPublish: boolean,
  requireCheck: boolean,
  waiting: boolean,
) {
  local = local || noPublish;
  required = required || requireCheck;
  savedLocal = savedLocal || noPublish;
  savedCheck = savedCheck || requireCheck;
  if (waiting) return;
  if (!pending && !consumed) pending = true;
}

export function interrupt() {
  pending = false;
  lost = (local && !savedLocal) || (required && !savedCheck);
}

export function reply() {
  if (pending) {
    replies += 1;
    consumed = true;
    pending = false;
  }
}

export const sticky = () =>
  !lost && (!local || savedLocal) && (!required || savedCheck);
export const allowance = () => replies <= 1;
