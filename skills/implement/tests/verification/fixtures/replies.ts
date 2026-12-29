export const finding = (kind: string, example: string) => ({
  kind,
  clause: "same agreement",
  example,
  reason: "distinguish outcomes",
  remaining: "review the input",
});
export const draft = (
  session_id: string,
  expected: string,
  findings: unknown[] = [],
) => ({
  session_id,
  result: JSON.stringify({
    expected,
    findings,
    conditions: [{ clause: expected, method: "test" }],
  }),
});
export const verified = draft("v", "allow ten");
