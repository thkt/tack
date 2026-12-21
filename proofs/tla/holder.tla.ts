// One incumbent and one contender. The shell waits for permission on stdin.
let owner = true;
let waiting = false;
let registered = false;
let writing = false;
let descendant = false;
let contender = false;
let pidAlive = true;
let laterProcess = false;
let released = false;
let timedOut = false;

export function spawn() {
  if (owner && !waiting && !registered) {
    waiting = true;
    timedOut = false;
  }
}

export function register() {
  if (owner && waiting) registered = true;
}

export function permit() {
  if (owner && waiting && registered) {
    waiting = false;
    writing = true;
  }
}

export function fork() {
  if (writing) descendant = true;
}

export function exitLeader() {
  writing = false;
}

export function exitDescendant() {
  descendant = false;
}

export function timeout() {
  if (owner && writing) {
    timedOut = true;
    writing = false;
    descendant = false;
    registered = false;
  }
}

export function leave(crash: boolean) {
  if (owner) {
    owner = false;
    waiting = false;
    released = !crash;
    pidAlive = !crash;
    if (!crash && !writing && !descendant) registered = false;
  }
}

export function recycle() {
  if (!pidAlive) {
    pidAlive = true;
    laterProcess = true;
  }
}

export function acquire() {
  const busy = pidAlive && !laterProcess && !released;
  if (!busy) {
    if (!registered || (!writing && !descendant)) contender = true;
  }
}

export const exclusive = () => !(contender && (owner || writing || descendant));
export const tracked = () => !(writing || descendant) || registered;
export const ended = () => !timedOut || (!writing && !descendant);
