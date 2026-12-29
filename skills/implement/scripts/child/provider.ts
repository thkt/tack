import { type WorktreeCall } from "../launch/state.ts";
import { type Problem, recoverWith } from "../launch/recovery.ts";

export type Provider = "claude" | "codex" | "agy";

const PROVIDERS: readonly Provider[] = ["claude", "codex", "agy"];

export const countsTokens = (provider: string) => provider !== "claude";

export const isProvider = (value: unknown): value is Provider =>
  PROVIDERS.includes(value as Provider);

export const recordedProviderOf = (
  stored: Record<string, unknown>,
): Provider | null => (isProvider(stored.provider) ? stored.provider : null);

const providerFromEnv = (): Provider => {
  if ((process.env.CODEX_THREAD_ID ?? "") !== "") return "codex";
  return (process.env.ANTIGRAVITY_CONVERSATION_ID ?? "") !== ""
    ? "agy"
    : "claude";
};

export const chosenProviderOf = (given: Provider | undefined): Provider =>
  given ?? providerFromEnv();

export const providerOf = (
  call: WorktreeCall,
  stored: Record<string, unknown>,
): Provider | Problem => {
  const recorded = recordedProviderOf(stored);
  if (recorded === null) return chosenProviderOf(call.provider);
  if (call.provider === undefined || call.provider === recorded)
    return recorded;
  return {
    reason: "provider-mismatch",
    next: recoverWith(
      call.worktree,
      "fresh",
      "provider-reset",
      "ask",
      "--provider",
      call.provider,
    ),
    detail: `launch.json of ${call.worktree} records the provider ${recorded}, and --provider asks for ${call.provider}.`,
  };
};
