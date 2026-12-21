import { separate } from "./rules.ts";

// Two worktrees have different implementation sessions. A pending turn belongs
// to the worktree, base, issue generation and implementation that submitted it.
let pending = false;
let savedTree = false;
let replaced = false;
let wrongResume = false;
let sharedReview = false;

export function submit(worktree: boolean) {
  if (!pending) {
    savedTree = worktree;
    replaced = false;
    pending = true;
  }
}

export function replaceImplementation(worktree: boolean) {
  if (worktree === savedTree) replaced = true;
}

export function restore(
  worktree: boolean,
  sameBase: boolean,
  sameIssue: boolean,
) {
  const sameSession = savedTree === worktree && !replaced;
  if (pending && sameBase && sameIssue && sameSession) {
    pending = false;
    wrongResume = worktree !== savedTree || replaced || !sameIssue || !sameBase;
  }
}

export function review(implementation: boolean, self: boolean, hasId: boolean) {
  if (separate(hasId, implementation, self))
    sharedReview = !hasId || implementation || self;
}

export const isolated = () => !wrongResume && !sharedReview;
