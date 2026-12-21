// Assume an open PR is visible on the next list call, including after response loss.
let exists = false;
let recorded = false;
let creates = 0;
let changedBase = false;
let closed = false;
let checked = false;
let confirmed = false;
let moved = false;
let ready = false;
let verified = false;
let reportedFailure = false;

export function publish(lostResponse: boolean) {
  if (!exists && !recorded && !closed) {
    exists = true;
    creates += 1;
    recorded = !lostResponse;
  }
}

export function reconcile() {
  if (exists && !changedBase && !moved && !closed) recorded = true;
}

export function retarget(merged: boolean) {
  if (!confirmed && exists) {
    changedBase = true;
    closed = merged;
  }
}

export function ci() {
  if (recorded && !changedBase && !closed && !moved) checked = true;
}

export function confirm() {
  if (checked && !changedBase && !closed && !moved) confirmed = true;
}

export function push() {
  if (!verified && !reportedFailure) moved = true;
}

export function switchReady() {
  if (confirmed && !reportedFailure) ready = true;
}

export function readBack(undoSucceeded: boolean) {
  if (ready && !reportedFailure) {
    if (moved) {
      ready = !undoSucceeded;
      reportedFailure = true;
    } else verified = true;
  }
}

export const once = () => creates <= 1;
export const safeSuccess = () =>
  !verified ||
  (recorded && checked && !closed && !changedBase && !moved && ready);
export const report = () => !reportedFailure || !verified;
