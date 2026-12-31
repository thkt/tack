export const finding = (example: string) => ({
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
  }),
});
export const verified = draft("v", "allow ten");
