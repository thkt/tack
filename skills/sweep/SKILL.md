---
name: sweep
description: Find codebase problems from one angle in a repository or path. Report evidence without editing or publishing. Use /discovery for product questions and /scoping for a selected change.
---

# /sweep

Stay read-only. Run [inspect.ts](scripts/inspect.ts) by absolute path with Bun in the target repo. Without a focus, run without arguments and offer the returned lenses or custom text. Exit 2 lists usage. Clarify ambiguity and use `path_hint` only for an intended path. Stop on inspection failure.

Use `LENS [PATH]` or `--focus TEXT [PATH]`. Preserve custom wording. Inspect submodules only on request by naming their path or adding `--submodules` before PATH. Use only the chosen lens or custom focus. Check callers and tests.

- `simplify` — For large results use `module_counts` and `files` to narrow by path or run `simplify --details` with the same scope. Detailed results split paths between `modules` and remaining `files`. Verify types, require calls and re-exports in source. Report parse failures. Check repeated guards, conditional spreads, single-use temporaries and forwarding functions. Verify that merging guards preserves short-circuiting and that removing a binding preserves evaluation order and closure references. Before passing a function directly, check callback arguments, receiver and overloads. Skip changes that only move complexity. Preserve inputs, outputs, effects and failures.
- `instructions` — Check individual claims against code, checks and human decisions. Keep unique guidance. Look beyond `documents` for extensionless files. Verify defaults against versions, effective settings and behavior without the rule.
- `state` — Include implicit contracts. Map transitions, guards and effects in a table or diagram. Ground invariants in callers, writes or tests. Distinguish reachable violations from valid or hypothetical traces.
- `dead` and `tests` — Before recommending test removal, name the remaining test and assertion that detect the same fault and effects under identical inputs. Describe how to break the behavior to verify detection. Retain uncertain cases.

Report in Japanese unless asked otherwise. State `commit`, `scope`, actual coverage, `excluded` paths with reasons and unexamined areas. For each finding give file:line, trigger, impact, evidence, verification inputs and expected results. Separate assumptions and unknowns. Explain how reductions preserve the agreed goal, what removal would break and how to resolve uncertainty.

Stop at findings. Hand only user-selected findings to [scoping](../scoping/SKILL.md) with the same evidence, revision, scope, inputs, environment and verification gaps. Recheck stale evidence. Leave solution design and agreement to scoping. Publication requires a separate request.
