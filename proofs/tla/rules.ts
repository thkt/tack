// Pure transition rules shared by the TLA-ts models and the implementation checks.
export const stepStop = (count: number, repeated: boolean) =>
  count >= 20 ? "step-limit" : repeated ? "no-progress" : null;

// An accepted review on the current tree without a capture.
export function decision(
  failed: boolean,
  running: boolean,
  retried: boolean,
  command: boolean,
  agreed: boolean,
  required: boolean,
  current: boolean,
  isolated: boolean,
  committed: boolean,
) {
  if (failed) return running && (retried || !command) ? "stop" : "continue";
  if (!agreed) return "stop";
  if (committed && isolated && current) return "done";
  if (command) return running ? "finalize" : "stop";
  if (!isolated || required || current) return "stop";
  return running && !committed ? "finalize" : "done";
}

export const timeoutRetry = (
  current: boolean,
  command: boolean,
  agreed: boolean,
) => (current && command && agreed ? "finalize" : "stop");

export const canJoin = (
  fresh: boolean,
  covered: boolean,
  executed: boolean,
  passed: boolean,
  confirmed: boolean,
  defect: boolean,
) => fresh && covered && executed && passed && confirmed && !defect;

export const canAccept = (
  rejected: boolean,
  pending: boolean,
  required: boolean,
) => !rejected && !pending && !required;

export const canReuse = (
  tree: boolean,
  script: boolean,
  issue: boolean,
  media: boolean,
) => tree && script && issue && media;

export const increment = (previous: number, reported: number) =>
  reported > previous ? reported - previous : 0;

export const separate = (
  hasId: boolean,
  sameImplementation: boolean,
  sameSelf: boolean,
) => hasId && !sameImplementation && !sameSelf;

export const dispatch = (failed: boolean, next: number, active: number) =>
  !failed && next < 3 && active < 2;
export const charge = (reused: boolean, reported: number, measured: number) =>
  reused ? measured : reported;
