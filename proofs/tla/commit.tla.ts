// The old branch tip is the compare-and-swap precondition for update-ref.
let staged = false;
let built = false;
let hookEdit = false;
let treeChanged = false;
let headMoved = false;
let published = false;

export function stage() {
  if (!built && !treeChanged) staged = true;
}

export function commit(restaged: boolean) {
  if (staged && !built) {
    hookEdit = restaged;
    built = true;
  }
}

export function edit() {
  if (!published) treeChanged = true;
}

export function otherCommit() {
  if (!published) headMoved = true;
}

export function updateRef() {
  if (built && !hookEdit && !treeChanged && !headMoved) published = true;
}

export const checked = () =>
  !published || (staged && built && !hookEdit && !treeChanged && !headMoved);
