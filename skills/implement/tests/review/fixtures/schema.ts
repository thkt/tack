const text = { type: "string" };

function closed(properties: Record<string, unknown>) {
  return {
    type: "object",
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  };
}

const findings = {
  type: "array",
  items: closed({
    quote_id: { type: "integer" },
    proof: closed({
      kind: { type: "string", enum: ["none", "test", "ast-grep"] },
      path: text,
      content: text,
      rule: text,
    }),
    evidence: closed({
      occurrence: text,
      expected: text,
      observed: text,
      impact: text,
    }),
    locations: { type: "array", items: text },
    condition: text,
    problem: text,
    action: text,
  }),
};

export const REVIEW_SCHEMA = closed({ findings, verified: text });
export const JUDGING_SCHEMA = closed({
  findings,
  verified: text,
  previous: {
    type: "array",
    items: closed({
      key: text,
      state: { type: "string", enum: ["fixed", "open", "withdrawn"] },
      reason: text,
    }),
  },
});
