import { confirmation } from "../launch-state.ts";
export type ExpectedBody = { key: string; digest: string; media: string[] };
export type BuiltBody = ExpectedBody & { text: string };

const MEDIA_HEADING = "## Media";
const ASSET =
  /https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;
const referenceOf = (path: string, url = path): string => `![${path}](${url})`;
const isVideo = (path: string): boolean => path.toLowerCase().endsWith(".webm");

export function matchBody({ media, key, digest }: ExpectedBody, body: unknown) {
  if (typeof body !== "string" || !body.endsWith("\n")) return null;
  if (!media.length)
    return confirmation(key, body) === digest ? { body, missing: [] } : null;
  const sections = body.slice(0, -1).split("\n\n");
  const missing: string[] = [];
  for (const path of media.toReversed()) {
    const value = sections.pop();
    if (!value || sections.pop() !== label(path)) return null;
    if (value === referenceOf(path)) {
      missing.push(path);
      continue;
    }
    const asset = ASSET.exec(value)?.[0];
    if (!asset || value !== (isVideo(path) ? asset : referenceOf(path, asset)))
      return null;
  }
  if (sections.pop() !== MEDIA_HEADING) return null;
  const text = [...sections, ...mediaSection(media)].join("\n\n") + "\n";
  return confirmation(key, text) === digest
    ? { body, missing: missing.reverse() }
    : null;
}

const label = (path: string) => `\`${path}\``;

export const mediaSection = (media: string[]): string[] =>
  media.length === 0
    ? []
    : [
        MEDIA_HEADING,
        ...media.flatMap((path) => [label(path), referenceOf(path)]),
      ];
