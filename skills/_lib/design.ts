export const designCriteria = {
  async: {
    principle: "Let independent work overlap on hot paths.",
    condition: "Sequential waits delay independent work on a hot path.",
    evidence:
      "Identify the dependencies and explain how concurrency would affect latency and execution order.",
  },
  state: {
    principle: "Make contradictory states unrepresentable.",
    condition:
      "Boolean flags can reach a combination that violates a state invariant.",
    evidence:
      "Name the invariant and trace the transitions that produce the conflicting flags.",
  },
  modules: {
    principle: "Keep module-specific decisions inside the module.",
    condition:
      "Callers handle special cases, validation, or argument derivation owned by the module.",
    evidence:
      "Show how moving the logic into the module would change caller and module responsibilities.",
  },
  defense: {
    principle:
      "Match defensive code to plausible failures at input boundaries.",
    condition:
      "Validation repeats an existing guarantee or exception handling adds complexity without addressing a plausible failure.",
    evidence:
      "Identify the input boundary, possible failure, likelihood, and added complexity.",
  },
  dead: {
    principle: "Keep code and documentation aligned with supported behavior.",
    condition:
      "Code is unused, compatibility logic is obsolete, or documentation contradicts the code.",
    evidence:
      "Check references, current behavior, and effects of removal on stored data.",
  },
  tests: {
    principle:
      "Test observable behavior and preserve distinct failure coverage.",
    condition: "Tests duplicate coverage or depend on implementation details.",
    evidence:
      "Identify the overlapping behavior or internal dependency. Before proposing deletion, name a remaining test that detects the same failure under the same conditions and explain how to break the behavior to verify it.",
  },
  suppressions: {
    principle: "Address the cause of repeated rule suppressions.",
    condition:
      "A rule is suppressed in at least two places, excluding @ts-expect-error directives that test type rejection.",
    evidence:
      "Group the locations by rule or cause. Propose a single fix or explain why none works. Never suggest disabling rules or excluding files.",
  },
  races: {
    principle: "Preserve shared state guarantees across asynchronous work.",
    condition:
      "Interleaved reads and writes across await can violate a caller's expectations.",
    evidence:
      "Show the reads, writes, and event order that violate the expected behavior.",
  },
};
