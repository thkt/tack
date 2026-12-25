declare const Bun: { which(command: string): string | null };

const git = Bun.which("git");
if (!git) throw new Error("git not found in PATH");
export const realGit = git;
