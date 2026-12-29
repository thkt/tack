import {
  CLEAN_REVIEWS,
  IMPLEMENTED,
  ISSUE_REPLY,
  resolution,
  sampleTest,
} from "../../fixtures/launcher.ts";
import { setup as prepare } from "./setup.ts";

export const path = "result.test.ts";
export const original = sampleTest("branch");
export const merged = original + 'test("verify 0",()=>{});';
export const resolved = {
  resolve: [resolution(path, original, merged)],
  ...CLEAN_REVIEWS,
};

export function setup(
  after: string | null = merged,
  files?: Record<string, string>,
) {
  return prepare(
    {
      implement: [{ ...IMPLEMENTED, files: { [path]: original } }],
      resolve: after === null ? undefined : [resolution(path, original, after)],
    },
    false,
    ISSUE_REPLY.body,
    files,
  );
}
