import { sha256 } from "../../scripts/launch/state.ts";
export function verifiedAgreement(base: string, issue_digest: string) {
  const body = "body",
    patch = "tests";
  const history = {
    phase: "frozen",
    original: {
      baseline: [{ path: "file.test.ts", cases: [] }],
      expected: "test",
      session_id: "verifier",
      conditions: [{ clause: "test", method: "test" }],
      patch,
      paths: ["file.test.ts"],
      findings: [],
    },
  };
  return {
    base,
    issue_digest,
    verification: {
      base,
      issue_digest,
      body,
      history,
      seal: sha256(JSON.stringify([base, issue_digest, body, history])),
    },
  };
}
