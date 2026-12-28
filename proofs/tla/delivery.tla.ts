// Assume an open PR is visible on the next list call, including after response loss.
let exists = false;
let recorded = false;
let creates = 0;
let changedBase = false;
let closed = false;
let checked = false;
let moved = false;
let verified = false;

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
  if (!verified && exists) {
    changedBase = true;
    closed = merged;
  }
}

export function ci() {
  if (recorded && !changedBase && !closed && !moved) checked = true;
}

export function push() {
  if (!verified) moved = true;
}

export function verify() {
  if (checked && !changedBase && !closed && !moved) verified = true;
}

export const once = () => creates <= 1;
export const safeSuccess = () =>
  !verified || (recorded && checked && !closed && !changedBase && !moved);
