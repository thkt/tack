import { which } from "bun";

const git = which("git");
if (!git) throw new Error("git not found in PATH");
export const realGit = git;
